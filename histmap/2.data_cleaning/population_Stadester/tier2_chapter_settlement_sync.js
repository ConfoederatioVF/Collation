//Streaming 2-pass synchroniser for Viscount chapter `*_settlements.json` updates into Stadestér 2.0 shards.
//Protects Tier-1 demographic shocks, SHK_* war citations, and 1975-2026 GHS-POP composition unconditionally.

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

let {
  DV_DIR,
  REGISTRY_PATH,
  STAD5_DIR,
  StadesterShardStreamUtils,
  TRANS_DIR
} = require("./stadester_shard_stream_utils.js");

let POP_REG_DIR = path.join(global.main_dir, "histmap/1.data_raw/population_regional");

let Tier2ChapterSettlementSync = {
  /**
   * Walks all macroregion chapter directories collecting `*_settlements.json` paths paired with descriptors.
   *
   * @param {string} arg0_root_dir
   *
   * @returns {Array<Object>}
   */
  collectChapterSettlementFiles: function (arg0_root_dir) {
    //Convert from parameters
    let root_dir = path.resolve(arg0_root_dir || POP_REG_DIR);

    //Declare local instance variables
    let out_list = [];
    let regions = fs.readdirSync(root_dir)
      .filter(function (arg0_d) { return !arg0_d.startsWith("_") && fs.statSync(path.join(root_dir, arg0_d)).isDirectory(); })
      .sort();

    let walkDir = function (arg0_dir, arg1_region) {
      let ents = fs.readdirSync(arg0_dir, { withFileTypes: true }).sort(function (arg0_a, arg1_b) {
        return arg0_a.name.localeCompare(arg1_b.name);
      });
      for (let i = 0; i < ents.length; i++) {
        let ent = ents[i];
        let fp = path.join(arg0_dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name.startsWith("_") || ent.name === "figures" || ent.name === "papers") continue;
          walkDir(fp, arg1_region);
        } else if (ent.name.endsWith("_settlements.json")) {
          let stem = ent.name.slice(0, -"_settlements.json".length);
          let j5_path = path.join(arg0_dir, `${stem}.json5`);
          out_list.push({
            json5_path: fs.existsSync(j5_path) ? j5_path : "",
            region: arg1_region,
            settlements_path: fp,
            stem: stem
          });
        }
      }
    };

    //Function body
    for (let i = 0; i < regions.length; i++) {
      walkDir(path.join(root_dir, regions[i]), regions[i]);
    }

    //Return statement
    return out_list;
  },


  /**
   * Normalises a settlement name token for read-only coordinate+name fallback matching.
   *
   * @param {string} arg0_name
   *
   * @returns {string}
   */
  normaliseNameToken: function (arg0_name) {
    //Convert from parameters
    let raw = String(arg0_name || "").trim();

    //Return statement
    return raw
      .replace(/ß/gi, "ss")
      .normalize("NFD")
      .replace(/[\u0300-\u036f`'’"().,-]/g, " ")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  },


  /**
   * Pre-indexes chapter `*_settlements.json` populations per macroregion (`by_key` & `by_grid`).
   * Keeps memory compact (~50 MB) across all 14 macroregions.
   *
   * @param {Array<Object>} arg0_chapters
   *
   * @returns {Map<string, { by_key: Map<string, Array<Object>>, by_grid: Map<string, Array<Object>> }>}
   */
  indexChapterSettlementsByRegion: function (arg0_chapters) {
    //Convert from parameters
    let chapters = Array.isArray(arg0_chapters) ? arg0_chapters : [];

    //Declare local instance variables
    let reg_index = new Map();

    //Function body
    for (let i = 0; i < chapters.length; i++) {
      let ch = chapters[i];
      if (!reg_index.has(ch.region))
        reg_index.set(ch.region, { by_grid: new Map(), by_key: new Map(), chapter_count: 0 });
      let bucket = reg_index.get(ch.region);
      bucket.chapter_count++;

      let raw_sett = JSON.parse(fs.readFileSync(ch.settlements_path, "utf8"));
      let items = Array.isArray(raw_sett) ? raw_sett : Object.entries(raw_sett).map(function (arg0_e) {
        let v = arg0_e[1];
        if (v && !v.key) v.key = arg0_e[0];
        return v;
      });

      for (let x = 0; x < items.length; x++) {
        let sc = items[x];
        if (!sc || !sc.population || typeof sc.population !== "object") continue;
        let pop_clean = {};
        let has_valid_pop = false;
        for (let [yk, yv] of Object.entries(sc.population)) {
          let y_num = Number(yk);
          let val = Math.round(Number(yv));
          if (Number.isFinite(y_num) && Number.isFinite(val) && val > 0 && y_num < 1975) {
            pop_clean[String(y_num)] = val;
            has_valid_pop = true;
          }
        }
        if (!has_valid_pop) continue;

        let compact = {
          chapter: ch.stem,
          coords: Array.isArray(sc.coords) && sc.coords.length >= 2 ? [Number(sc.coords[0]), Number(sc.coords[1])] : null,
          key: sc.key || "",
          name_norm: this.normaliseNameToken(sc.name),
          population: pop_clean,
          region: ch.region
        };
        if (compact.key) {
          if (!bucket.by_key.has(compact.key)) bucket.by_key.set(compact.key, []);
          bucket.by_key.get(compact.key).push(compact);
        }
        if (compact.coords && Number.isFinite(compact.coords[0]) && Number.isFinite(compact.coords[1]) && compact.name_norm.length >= 2) {
          let gk = `${Math.floor(compact.coords[0])}_${Math.floor(compact.coords[1])}`;
          if (!bucket.by_grid.has(gk)) bucket.by_grid.set(gk, []);
          bucket.by_grid.get(gk).push(compact);
        }
      }
    }

    //Guard: Flag and quarantine cloned nearby high-population series before syncing into Stadestér 2.0
    let gaz_engine_path = path.join(POP_REG_DIR, "_shared/lib/viscount_gazetteer_census_engine.js");
    if (fs.existsSync(gaz_engine_path)) {
      let gaz_engine = require(gaz_engine_path);
      if (gaz_engine && typeof gaz_engine.detectClonedPopulationSeries === "function") {
        reg_index.forEach(function (arg0_bucket, arg1_region) {
          let merged_recs = [];
          arg0_bucket.by_key.forEach(function (arg0_arr, arg1_key) {
            let pop_merged = {};
            let coords = null;
            for (let i = 0; i < arg0_arr.length; i++) {
              if (!coords && arg0_arr[i].coords) coords = arg0_arr[i].coords;
              Object.assign(pop_merged, arg0_arr[i].population);
            }
            merged_recs.push({ coords: coords, key: arg1_key, name: arg1_key, population: pop_merged });
          });
          let clone_rep = gaz_engine.detectClonedPopulationSeries(merged_recs);
          if (clone_rep.count > 0) {
            let blocked_years_by_key = new Map();
            for (let i = 0; i < clone_rep.clusters.length; i++) {
              let cl = clone_rep.clusters[i];
              let pair_keys = [cl.a, cl.b];
              for (let p = 0; p < pair_keys.length; p++) {
                if (!blocked_years_by_key.has(pair_keys[p])) blocked_years_by_key.set(pair_keys[p], new Set());
                let yset = blocked_years_by_key.get(pair_keys[p]);
                for (let y = 0; y < cl.years.length; y++) yset.add(String(cl.years[y]));
              }
            }
            blocked_years_by_key.forEach(function (arg0_yset, arg1_key) {
              let arr = arg0_bucket.by_key.get(arg1_key) || [];
              for (let i = 0; i < arr.length; i++) {
                arg0_yset.forEach(function (arg0_yk) {
                  delete arr[i].population[arg0_yk];
                });
              }
            });
            console.error(`[Tier2ChapterSettlementSync] Quarantined ${blocked_years_by_key.size} settlement(s) with cloned high-population series in ${arg1_region} (${clone_rep.count} pair(s)).`);
          }
        });
      }
    }

    //Return statement
    return reg_index;
  },


  /**
   * Returns true if a Stadestér settlement year is protected by Tier-1 shock remediation, `SHK_*` citations,
   * wartime large-city protection, or `1975-2026` GHS-POP override.
   *
   * @param {Object} arg0_city
   * @param {number} arg1_year
   * @param {boolean} arg2_has_shock_cit
   *
   * @returns {boolean}
   */
  isProtectedYear: function (arg0_city, arg1_year, arg2_has_shock_cit) {
    //Convert from parameters
    let city = arg0_city;
    let has_shock_cit = Boolean(arg2_has_shock_cit);
    let yr = Number(arg1_year);

    //Guard clauses
    if (!Number.isFinite(yr)) return true;
    if (yr >= 1975) return true; //GHS-POP override 1975-2026

    //Check explicit Tier-1 / Tier-2 shock years & markers
    if (Array.isArray(city._shock_years) && city._shock_years.indexOf(yr) !== -1) return true;
    if (Array.isArray(city._war_displacement_years) && city._war_displacement_years.indexOf(yr) !== -1) return true;
    if (city._tier2_ww_areal && ((yr >= 1914 && yr <= 1921) || (yr >= 1937 && yr <= 1950))) return true;
    if ((has_shock_cit || city._war_displacement === true) && ((yr >= 1914 && yr <= 1921) || (yr >= 1937 && yr <= 1950))) return true;

    //Preserve Tier-1 large settlement wartime years
    let pops = (city && city.population) ? Object.values(city.population).map(Number).filter(Number.isFinite) : [];
    let max_pop = pops.length > 0 ? Math.max.apply(null, pops) : 0;
    if (max_pop >= 25000 && ((yr >= 1914 && yr <= 1921) || (yr >= 1937 && yr <= 1950))) return true;

    //Return statement
    return false;
  },


  /**
   * Checks whether a city's resolved citations already reference a wartime `SHK_S90`/`SHK_S97`/displacement study.
   *
   * @param {Array<string>} arg0_cits
   *
   * @returns {boolean}
   */
  hasWartimeShockCitation: function (arg0_cits) {
    let cits = Array.isArray(arg0_cits) ? arg0_cits : [];
    for (let i = 0; i < cits.length; i++) {
      let s = String(cits[i] || "");
      if (/\b(Weinberg|Krivosheev|Prost|Afkhami|First World War|Second World War|Soviet Casualties)\b/i.test(s))
        return true;
    }
    return false;
  },


  /**
   * Executes streaming dry-run or live sync from chapter `*_settlements.json` files into Stadestér 2.0 shards.
   *
   * @param {Object} [arg0_options]
   *  @param {boolean} [arg0_options.apply=false]
   *  @param {boolean} [arg0_options.dry_run=true]
   *  @param {string} [arg0_options.out_report]
   *  @param {string} [arg0_options.stad_dir]
   *
   * @returns {Object}
   */
  runSync: function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    let apply_mode = Boolean(options.apply);
    let out_report = options.out_report ? path.resolve(options.out_report) :
      path.join(global.main_dir, "tests/viscount_rmd_audit/tier2_chapter_sync_report.json");
    let read_dir = options.stad_dir ? path.resolve(options.stad_dir) : STAD5_DIR;
    let trans_dir = options.trans_dir ? path.resolve(options.trans_dir) : TRANS_DIR;
    let dv_dir = options.dv_dir ? path.resolve(options.dv_dir) : DV_DIR;

    //Declare local instance variables
    let buf_years = StadesterShardStreamUtils.getBufferYears();
    let chapters = this.collectChapterSettlementFiles(POP_REG_DIR);
    let cur_src_map = global.StadesterSourceMap.readSourceMap(read_dir) || { sources: {} };
    let cur_old_dict = cur_src_map.sources || {};
    let dens_lists = StadesterShardStreamUtils.initDensityLists(buf_years);
    let dirty_keys_by_shard = new Map();
    let { manifest: cur_man, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(read_dir);
    let reg_index = this.indexChapterSettlementsByRegion(chapters);
    let registry = JSON5.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));

    let cit_to_tmp_id = new Map();
    let tmp_id_to_cit = new Map();
    let tmp_seq = 0;
    let unique_cits_set = new Set();

    let assignTmpCitIds = function (arg0_cits) {
      let out = [];
      for (let c of arg0_cits) {
        if (!c) continue;
        unique_cits_set.add(c);
        if (!cit_to_tmp_id.has(c)) {
          tmp_seq++;
          let ts = String(tmp_seq);
          cit_to_tmp_id.set(c, ts);
          tmp_id_to_cit.set(ts, c);
        }
        out.push(cit_to_tmp_id.get(c));
      }
      return out.join(";");
    };

    let stats = {
      apply_mode: apply_mode,
      chapters_scanned: chapters.length,
      cities_initial: 0,
      cities_matched: 0,
      cities_modified: 0,
      deletions: 0,
      ghsl_years_untouched: 0,
      per_region: {},
      unique_sources_after: 0,
      years_added: 0,
      years_skipped_protected: 0,
      years_updated: 0
    };

    //1. Pass 1: Stream ONE shard at a time (strictly zero full-dataset heap load)
    console.log(`[Tier2ChapterSettlementSync] Streaming ${shard_files.length} shards (apply=${apply_mode})...`);
    for (let i = 0; i < shard_files.length; i++) {
      let sf = shard_files[i];
      let fp = path.join(read_dir, sf.fn);
      let obj = JSON.parse(fs.readFileSync(fp, "utf8"));
      let dirty_set = new Set();
      let region_code = sf.proj_code;
      let r_idx = reg_index.get(region_code);

      if (!stats.per_region[region_code]) {
        stats.per_region[region_code] = {
          chapters: r_idx ? r_idx.chapter_count : 0,
          matched: 0,
          modified: 0,
          years_added: 0,
          years_updated: 0
        };
      }

      for (let ck of Object.keys(obj)) {
        let t_city = obj[ck];
        if (!t_city || typeof t_city !== "object") continue;
        stats.cities_initial++;

        let resolved_cits = StadesterShardStreamUtils.resolveCleanCitations(t_city, region_code, cur_old_dict, registry, []);
        let has_shock_cit = this.hasWartimeShockCitation(resolved_cits);

        if (r_idx && t_city.population && typeof t_city.population === "object") {
          let matches = [];
          if (r_idx.by_key.has(ck)) {
            matches = r_idx.by_key.get(ck);
          } else if (t_city.name && Array.isArray(t_city.coords) && t_city.coords.length >= 2) {
            let t_lat = Number(t_city.coords[0]);
            let t_lng = Number(t_city.coords[1]);
            let t_norm = this.normaliseNameToken(t_city.name);
            if (Number.isFinite(t_lat) && Number.isFinite(t_lng) && t_norm.length >= 2) {
              for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                  let grid_arr = r_idx.by_grid.get(`${Math.floor(t_lat) + dx}_${Math.floor(t_lng) + dy}`);
                  if (!grid_arr) continue;
                  for (let b = 0; b < grid_arr.length; b++) {
                    let cand = grid_arr[b];
                    if (Math.abs(cand.coords[0] - t_lat) > 0.02 || Math.abs(cand.coords[1] - t_lng) > 0.02) continue;
                    if (cand.name_norm === t_norm) matches.push(cand);
                  }
                }
              }
            }
          }

          if (matches.length > 0) {
            stats.cities_matched++;
            stats.per_region[region_code].matched++;
            let city_changed = false;

            for (let m_i = 0; m_i < matches.length; m_i++) {
              let sc = matches[m_i];
              let p_entries = Object.entries(sc.population);
              for (let y_i = 0; y_i < p_entries.length; y_i++) {
                let yk = String(p_entries[y_i][0]);
                let y_num = Number(yk);
                let yv = Number(p_entries[y_i][1]);
                if (!Number.isFinite(y_num) || !Number.isFinite(yv) || yv <= 0) continue;

                if (this.isProtectedYear(t_city, y_num, has_shock_cit)) {
                  stats.years_skipped_protected++;
                  continue;
                }

                let cur_v = t_city.population[yk];
                if (cur_v === undefined || cur_v === null) {
                  if (apply_mode) t_city.population[yk] = yv;
                  stats.years_added++;
                  stats.per_region[region_code].years_added++;
                  city_changed = true;
                } else {
                  let cur_num = Number(cur_v);
                  let rel_diff = cur_num > 0 ? Math.abs(yv - cur_num) / cur_num : (yv > 0 ? 1 : 0);
                  if (Math.abs(yv - cur_num) >= 2 && rel_diff > 0.01) {
                    if (apply_mode) t_city.population[yk] = yv;
                    stats.years_updated++;
                    stats.per_region[region_code].years_updated++;
                    city_changed = true;
                  }
                }
              }
            }

            if (city_changed) {
              stats.cities_modified++;
              stats.per_region[region_code].modified++;
              dirty_set.add(ck);
              if (apply_mode) {
                resolved_cits = StadesterShardStreamUtils.resolveCleanCitations(t_city, region_code, cur_old_dict, registry, [region_code]);
              }
            }
          }
        }

        if (apply_mode) {
          t_city.source = assignTmpCitIds(resolved_cits);
          if (t_city.sources !== undefined) delete t_city.sources;
          if (t_city._granular_sources !== undefined) delete t_city._granular_sources;
          StadesterShardStreamUtils.recordCityDensities(t_city, buf_years, dens_lists);
        }
      }

      if (apply_mode) {
        dirty_keys_by_shard.set(sf.fn, dirty_set);
        let entries = Object.entries(obj);
        obj = null;
        StadesterShardStreamUtils.streamWriteSingleShardAtomic(path.join(trans_dir, sf.fn), entries);
        entries = null;
      } else {
        obj = null;
      }
      if (typeof global.gc === "function") global.gc();
    }

    //2. Pass 2 (only on --apply): recompute density/buffers + remap global sorted source IDs + mirror all 3 dirs
    if (apply_mode) {
      let mirror_res = StadesterShardStreamUtils.runPass2DensityAndSourceMirror({
        buf_years: buf_years,
        cur_man: cur_man,
        dens_lists: dens_lists,
        dirty_keys_by_shard: dirty_keys_by_shard,
        dv_dir: dv_dir,
        shard_files: shard_files,
        stad5_dir: read_dir,
        tmp_id_to_cit: tmp_id_to_cit,
        trans_dir: trans_dir,
        unique_cits_set: unique_cits_set
      });
      stats.unique_sources_after = mirror_res.unique_sources;
    }

    fs.mkdirSync(path.dirname(out_report), { recursive: true });
    fs.writeFileSync(out_report, JSON.stringify(stats, null, 2));
    console.log(`[Tier2ChapterSettlementSync] apply=${apply_mode} matched=${stats.cities_matched} modified=${stats.cities_modified} added=${stats.years_added} updated=${stats.years_updated} protectedSkipped=${stats.years_skipped_protected}`);

    //Return statement
    return stats;
  }
};

if (require.main === module) {
  let apply_flag = process.argv.includes("--apply");
  Tier2ChapterSettlementSync.runSync({ apply: apply_flag, dry_run: !apply_flag });
}

module.exports = { Tier2ChapterSettlementSync };
