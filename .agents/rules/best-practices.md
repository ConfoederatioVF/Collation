---
trigger: always_on
---

Prioritise long-term human maintainability.

## File Management.

Extra folders to keep in mind for this project:

- /histmap/ - Data pipeline scripts for non-real time data.
- /livemap/ - Data pipeline scripts for real-time data.
- /localisation/ - Localisation strings.

## Root Directory Hygiene & Config Placement.

- **DO NOT place temporary scripts, `.txt` dumps, `.json` scratch files, or debug artefacts in the repository root** (`Project 1509 - SVEA/` or `Project 1436 - Dataview/`). Temporary testing files belong in `/tests/` and MUST be deleted when their use has expired.
- **`common/stadester/` MUST NOT exist.** All Stadestér configuration files (`coord_overrides.json5`, `ghs_pop_partition.json5`, `populstat_countries.json5`, `stadester_config.js`, etc.) belong in `/histmap/2.data_cleaning/population_Stadester/config/`.

## Documentation.

- **DO NOT edit `README.md` files** (including repository root and sub-project `README.md` files). `README.md` is authored and maintained for humans to read.
- When documentation, changelog, or bibliography additions are needed, output the suggested Markdown block directly in the conversation for the user to copy and paste instead of modifying `README.md`, unless the user explicitly instructs you to edit a specific `README.md` file.