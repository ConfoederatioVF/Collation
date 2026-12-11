# `VISCOUNT-STEER v2.0` — Blind Visual & Red-Team Steering Rubric

This rubric governs every `blind_visual_auditor` and `adversarial_red_team_steerer` review. You are strictly read-only, receive **zero hints** about what may or may not have been fixed, and MUST inspect each rendered map image directly from first principles.

---

## Mandatory Output Schema (Strict JSON Only)

```json
{
  "approved": false,
  "total_defects": 1,
  "panel_audits": [
    {
      "filename": "05_gaul_med_588bc.png",
      "year": -588,
      "transcribed_labels": [
        {
          "label": "Roma",
          "pop": "82.6k",
          "era_toponym_ok": true,
          "pop_plausibility_ok": true,
          "hygiene_ok": true,
          "spatial_ok": true,
          "issue": null
        },
        {
          "label": "Cenabum Aureliani",
          "pop": "34.6k",
          "era_toponym_ok": false,
          "pop_plausibility_ok": false,
          "hygiene_ok": true,
          "spatial_ok": true,
          "issue": "Late Roman compound name and back-projected imperial population (34.6k) in 588 BC Gaul"
        }
      ],
      "defects_found": 1,
      "defects": [
        "..."
      ]
    }
  ]
}
```

**Anti-Skimming Rule:** You MUST transcribe **every readable label and population** on every PNG into `transcribed_labels`. Any submission transcribing `< 85%` of the rendered labels in the image will be mechanically rejected by `validate_steering_gate.js` even if `approved: true`.

---

## Four Grading Axes (Every Label Must Pass All 4)

1. **`era_toponym_ok`** — Is the displayed name contemporaneous for `(region, year)`?
   - **FAIL** on modern European names in `< 1 AD` antiquity (e.g. `Soissons`, `Évreux`, `Auxerre`, `Nevers`, `Limoges`, `Nîmes`, `Marseille`, `Trier`, `Augsburg`, `Teramo`, `Southampton` in `588 BC`).
   - **FAIL** on Roman imperial/colonial names prior to province conquest (`43 AD` Britain, `-58 BC` Interior Gaul, `-121 BC` Narbonensis, `-15 BC` Germania/Raetia/Noricum, `-181 BC` Cisalpine Gaul, `-123 BC` Hispania, `45/106 AD` Moesia/Dacia) — e.g. `Lugovalion`, `Anderida`, `Dubris`, `Gesoriacum`, `Cenabum Aureliani`, `Aquileia`, `Mediolanum Santonum`, `Virunum`, `Portus Veneris`, `Portus Magonis`, `Dianinum`, `Ariminum`.
   - **FAIL** on tribal ethnonyms (`Catalauni`, `Trecae`, `Baiocasses`, `Andecavi`, `Venetus`, `Dumnonia`), kingdoms/polities/administrative wrappers (`* State`, `* Kingdom`, `* Chiefdom`, `* Tribes`, `Rural Municipality of ...`, `City of Manila`), or pre-1500 European/colonial names in the Americas or Oceania (`San *`, `Port *`, `Fort *`).
   - **Canonical Archaeological Type-Site Clarification (User Rule #5)**: Iconic excavated pre-contact world-civilisation capitals with no surviving pre-contact indigenous name (`La Venta`, `Tres Zapotes`, `San José Mogote`, `Moundville`, `Spiro`) are permitted **only** when accurately dated to their active occupation era. All other non-indigenous pre-1500 names in the Americas/Oceania — modern colonial towns, ranches, landowner surnames (`Albert Bell`, `Prather`, `Dillow's Ridge`, `Hanna`, `Cuello`), generic topographic nicknames (`Cerro Arena`, `Cerrillos`, `Caballo Muerto`, `Granite Gate`), anachronistic post-contact compounds (`San Lorenzo Tenochtitlán`, `Antigua *`), and European explorer names (`D'Entrecasteaux`) — **FAIL**.
   - **FAIL** on modern new towns (`El-Tagamu El Khames`, `Russeifa`) appearing centuries before foundation, or late medieval/modern exonyms (e.g. `Jassy`/`Yassy` on `Türkistan`, English `Munich`/`Vienna`/`Warsaw`/`Prague` instead of local endonyms, Polish-partition ASCII without diacritics).

2. **`pop_plausibility_ok`** — Is the displayed population plausible for `(region, year)`?
   - Scope blocking defects strictly to egregious single-settlement data bugs — **never** flag bulk demographic curve shapes or demand regional down-scaling across a toponymy remediation run:
   - **FAIL** on back-projected `10k–45k` imperial populations in pre-Roman Western/Central Europe (`588 BC`), Maya Classic spikes in `-588 BC` (`Chichén Itzá 100k`, `Tikal`), or unattested mega-cities in `-500 BC` Oceania/forager belts.
   - **FAIL** on Early Holocene (`<= -6000 BC`) caves `> 48` or open-air hunter-gatherer camps `> 65` (`Gua Niah 395`), or Early Neolithic sites carrying `1.5k–5k` inflated counts.
   - **FAIL** on repeated identical placeholder numbers across a region (`358`, `481`, `604`, `180`, `240`).

3. **`hygiene_ok`** — Is the label clean canonical Latin orthography free of artefacts?
   - **FAIL** on opaque archaeological/survey codes (`Tell Gelsenah A061`, `Site 2`, `AK 241`, `WS884`, `PS493`).
   - **FAIL** on modern excavation/infrastructure/farm/street titles in antiquity (`Eton Rowing Lake Dorney`, `Rectory Farm`, `Fields Farm`, `Saltwood Tunnel`, `RAF *`, `Pipeline`, `Reservoir`, `Quarry`, `Barracks`, `213 Borough High Street`, `2 Peremoha Mediaeval Hillfort`, `ArtHouse Building`).
   - **FAIL** on non-Latin scripts (`通州`, `Коломенское`), mixed-script Cyrillic homoglyphs (`Vialіkіja`, `Chatynіčy`), HTML entities (`&apos;`), unbalanced parentheses, or ALL-CAPS / lowercase formatting defects.

4. **`spatial_ok`** — Are coordinates, duplicates, baseline retention, and regional density free of structural bugs?
   - **FAIL** on duplicate nearby labels (`Rey` twice, `Colombes` twice, two `London`s at the same point).
   - **FAIL (`SC-32` Baseline Retention & Anti-Sparsity Audit)**: Inspect the panel header (`[... active vs ... baseline (...%)]`). **FAIL immediately** if retention is `< 92,0%` (highlighted in red), or if a panel exhibits hollowed-out rural hinterlands around preserved `12,5 km` metro pockets (the "pockets-only" culling signature).
   - **FAIL** on "Swiss-cheese" density voids around major landlocked cities in `1532–1800 AD` (`Praha`, `Paris`, `Wien`, `Milano`, `Zürich`, `Sheffield`, `Manchester`, `Bratislava`, `Baghdad`, `Tehrān`, `Moskva`, `Patna`, `Beijing`) or synthetic geometric clipping/culling artefacts — circular/annular culling rings, rectangular bounding-box discontinuities, Voronoi/Thiessen partitions, or regular gridded lattices — across any coordinate parallel, meridian, or border seam (`34,5°E`/`35°E`/`41°E` Russia/`POLARIS`, Right-Bank Ukraine, `35,0°N`/`71,0°E` Kashmir, `18,5°N` Laos, `Pale of Settlement`, `East Prussia`, `Pskov`). **NO-GEOMETRIC-CLIPPING LAW (`SC-31`)**: regular geometric shapes (bboxes, rectangles, circles, radial cutoffs, Voronoi/Thiessen, regular lattices, and shapes unaligned with historical reality) are strictly **READ-ONLY** (camera viewports and read-only diagnostics), NEVER **WRITE-TO** or automated clipping.
   - **Cross-Border Density Contrasts (Non-Blocking Advisory Only)**: Dense historical regions (e.g., France, UK, Greece, Turkey, Iran, Italy) next to sparser neighbours MUST NEVER be "fixed" by levelling down, thinning, or radial-capping the denser side. During a toponymy run, record cross-border sparsity contrasts only as optional non-blocking `enrichment_advisories` in prose, never as blocking `defects`.

---

## Adversarial Red-Team `SC-32` Verification Checklist

Every `adversarial_red_team_steerer` MUST verify and refuse `aligned: true` if any of the following fail:
1. `tests/alignment/retention_baseline_audit.json` (Gate `G10`) exists and reports `ok: true` with global retention `>= 99%`, per-region retention `>= 97%`, per-(country, epoch) retention `>= 95%` (baseline `>= 100`) / `>= 92%` (baseline `20..99`), and per-panel retention `>= 92%`.
2. `tests/alignment/reconciler_state/invariant_violations.jsonl` contains `0` unresolved `SC-32` breaches and `state.json` contains `0` `terminated_swarms`.
3. Reconciler destructive-op telemetry (`delete_city`, `delete_meta`, population-nulling ops) remains within per-swarm bounds and reflects targeted hygiene/toponymy fixes rather than mass culling or peel-layer sweeps.

---

## Regional Special-Case Rules (Round 50 Lock)

1. **Statutory Inner London, City of London & Outer London Boroughs**: Post-metropolitan act (`1965+`), the `12` Statutory Inner London boroughs are consolidated under unified `London` (~`3,16M` in `2025`), whilst the `City of London` remains distinct and the `20` Outer London boroughs remain tracked individually as separate statistical settlements.
2. **Cold War Berlin Split (`1949–1990`) & Reunification (`1990+`)**: During the partition period (`1949–1990`), Berlin must resolve distinctly into `West Berlin` and `East Berlin`; upon German reunification (`1990+`), both series consolidate back into unified `Berlin`.
