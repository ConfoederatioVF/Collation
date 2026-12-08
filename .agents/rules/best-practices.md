---
trigger: always_on
---

Prioritise long-term human maintainability.

## File Management.

Extra folders to keep in mind for this project:

- /histmap/ - Data pipeline scripts for non-real time data.
- /livemap/ - Data pipeline scripts for real-time data.
- /localisation/ - User-facing localisation strings (with runtime loader in `common/localisation/locales.js`). Never create an empty root `/locales/` directory.

## Root Directory Hygiene & Config Placement.

- **DO NOT place temporary scripts, `.txt` dumps, `.json` scratch files, or debug artefacts in the repository root** (`Project 1509 - SVEA/` or `Project 1436 - Dataview/`), nor in `/scratch/` or `/temp_jobs/`. Temporary testing files belong in `/tests/<job_subdir>/` and MUST be deleted when their use has expired (while preserving QA/diagnostic plots under `/tests/diagnostics/`).
- **`common/stadester/`, `common/atlas_subadmin/`, `common/subadmin_Atlas/`, and any dataset-local config folder under `/common/` MUST NOT exist.**
  - All Stadestér configuration files (`coord_overrides.json5`, `ghs_pop_partition.json5`, `populstat_countries.json5`, `stadester_config.js`, etc.) belong in `/histmap/2.data_cleaning/population_Stadester/config/`.
  - All Atlas subadmin configuration files (`atlas_subadmin_config.json5`, `regions/*_metadata.json5`, etc.) belong in `/histmap/2.data_cleaning/subadmin_Atlas/config/`.
  - All future local JSON/JSON5 data pipeline configs MUST be placed inside `/histmap/<n>.<step_name>/<domain>_<Dataset>/config/` (or `/livemap/.../config/`), keeping `/common/` strictly for project-wide application configs.

## Documentation.

- **DO NOT edit `README.md` files** (including repository root and sub-project `README.md` files). `README.md` is authored and maintained for humans to read.
- When documentation, changelog, or bibliography additions are needed, output the suggested Markdown block directly in the conversation for the user to copy and paste instead of modifying `README.md`, unless the user explicitly instructs you to edit a specific `README.md` file.