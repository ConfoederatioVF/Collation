//Initialise functions
{
  let fs = global.fs || require("fs");
  let path = global.path || require("path");

  /**
   * Compiles lossless semicolon-delimited `.source` IDs for Stadestér 2.0 settlements and emits
   * `stadester_sources.json` under an identical schema contract to `<macroregion>_subadmin_sources.json`.
   *
   * @class StadesterSourceMap
   */
  global.StadesterSourceMap = class {
    /**
     * Compiles globally deduplicated, 1-indexed citation IDs across all settlements in `arg0_stadester_obj`,
     * sets `city.source = "1;2;45"`, and strictly removes legacy `.sources` arrays and transient source fields.
     * @alias StadesterSourceMap.compileAndAttachSourceMap
     *
     * @param {Object} arg0_stadester_obj
     * @param {Object} [arg1_options]
     *  @param {Object} [arg1_options.existing_source_map] - Optional previously loaded `stadester_sources.json` for idempotent recompilation.
     *  @param {string} [arg1_options.registry_path]
     *
     * @returns {Object} Compiled `stadester_sources.json` payload
     */
    static compileAndAttachSourceMap (arg0_stadester_obj, arg1_options) {
      //Convert from parameters
      let stadester_obj = arg0_stadester_obj;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let all_keys;
      let cit_to_id = new Map();
      let city_citations = new Map();
      let existing_sources_dict = (options.existing_source_map && options.existing_source_map.sources) ?
        options.existing_source_map.sources : null;
      let registry = this.loadSourceRegistry(options.registry_path);
      let sources_obj = {};
      let unique_cits = [];

      //Guard clauses
      if (!stadester_obj || typeof stadester_obj !== "object") {
        console.error("[StadesterSourceMap] Invalid Stadestér object supplied.");
        return null;
      }

      //Function body
      all_keys = Object.keys(stadester_obj).sort();
      for (let i = 0; i < all_keys.length; i++) {
        let city = stadester_obj[all_keys[i]];
        if (!city || typeof city !== "object") continue;

        let raw_tokens = [];
        if (Array.isArray(city._granular_sources))
          for (let x = 0; x < city._granular_sources.length; x++) raw_tokens.push(city._granular_sources[x]);
        if (Array.isArray(city.sources))
          for (let x = 0; x < city.sources.length; x++) raw_tokens.push(city.sources[x]);
        if (typeof city.source === "string" && city.source.trim().length > 0) {
          let parts = this.splitTopLevelSemicolons(city.source);
          for (let x = 0; x < parts.length; x++) {
            let p_trim = parts[x].trim();
            if (!p_trim) continue;
            if (/^\d+$/.test(p_trim) && existing_sources_dict && existing_sources_dict[p_trim])
              raw_tokens.push(existing_sources_dict[p_trim]);
            else if (!/^\d+$/.test(p_trim))
              raw_tokens.push(p_trim);
          }
        }
        if (typeof city.type === "string" && city.type.trim().length > 0)
          raw_tokens.push(city.type.trim());

        let resolved = this.expandCitationTokens(raw_tokens, city, registry);
        city_citations.set(all_keys[i], resolved);
        for (let x = 0; x < resolved.length; x++) {
          if (!cit_to_id.has(resolved[x])) {
            cit_to_id.set(resolved[x], "");
            unique_cits.push(resolved[x]);
          }
        }
      }

      unique_cits.sort();
      for (let i = 0; i < unique_cits.length; i++) {
        let id_str = String(i + 1);
        cit_to_id.set(unique_cits[i], id_str);
        sources_obj[id_str] = unique_cits[i];
      }

      for (let i = 0; i < all_keys.length; i++) {
        let city = stadester_obj[all_keys[i]];
        if (!city || typeof city !== "object") continue;

        let resolved = city_citations.get(all_keys[i]) || [];
        let id_nums = [];
        let seen_ids = new Set();
        for (let x = 0; x < resolved.length; x++) {
          let id_str = cit_to_id.get(resolved[x]);
          if (id_str && !seen_ids.has(id_str)) {
            seen_ids.add(id_str);
            id_nums.push(Number(id_str));
          }
        }
        id_nums.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        city.source = id_nums.join(";");

        if (city.sources !== undefined) delete city.sources;
        if (city._granular_sources !== undefined) delete city._granular_sources;
        if (city._chapter_refs !== undefined) delete city._chapter_refs;
        if (city._chapter_ref !== undefined) delete city._chapter_ref;
        if (city.type !== undefined) delete city.type;
      }

      //Return statement
      return {
        citation_format: "MLA-9-Markdown",
        delimiter: ";",
        domain: "stadester_2.0",
        generated_at_gmt0: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        schema_version: "2.0",
        sources: sources_obj,
        total_sources: unique_cits.length
      };
    }


    /**
     * Resolves raw database tags, BibTeX keys, chapter refs, and bare Viscount project codenames
     * into deduplicated human-readable academic or census citations.
     * @alias StadesterSourceMap.expandCitationTokens
     *
     * @param {Array<string>} arg0_raw_tokens
     * @param {Object} arg1_city_obj
     * @param {Object} arg2_registry
     *
     * @returns {Array<string>}
     */
    static expandCitationTokens (arg0_raw_tokens, arg1_city_obj, arg2_registry) {
      //Convert from parameters
      let raw_tokens = Array.isArray(arg0_raw_tokens) ? arg0_raw_tokens : [];
      let city = arg1_city_obj || {};
      let registry = arg2_registry || {};

      //Declare local instance variables
      let bib_map = registry.bib_key_citations || {};
      let canonical_map = registry.canonical_db_sources || {};
      let chap_map = registry.chapter_fallback_citations || {};
      let chap_primary_map = registry.chapter_primary_citations || {};
      let chap_refs = [];
      let chap_seen = new Set();
      let concrete = [];
      let dataset_tag_map = registry.dataset_tag_citations || {};
      let dedup_chap_refs = [];
      let gran_map = registry.granular_token_citations || {};
      let project_codes = new Set();
      let proj_fallbacks = registry.project_fallback_citations || {};
      let seen = new Set();

      //Function body
      let addUnique = function (arg0_s) {
        let s = String(arg0_s || "").replace(/\s+/g, " ").trim();
        if (!s || /^[\s.,;:)\]}]+$/.test(s) || s === "viscount_regional" || s === "undefined" || s === "null" || s === "Unknown") return;
        if (/Existing\s+Verified\s+Monument\s+Inventory/i.test(s)) return;
        if (!seen.has(s)) {
          seen.add(s);
          concrete.push(s);
        }
      };

      let resolveTokenDirect = function (arg0_tok) {
        let t = String(arg0_tok || "").trim();
        let t_norm = t.toLowerCase().replace(/[\s-]+/g, "_");
        if (canonical_map[t.toLowerCase()]) return canonical_map[t.toLowerCase()];
        if (canonical_map[t_norm]) return canonical_map[t_norm];
        if (dataset_tag_map[t]) return dataset_tag_map[t];
        if (gran_map[t]) return gran_map[t];
        if (bib_map[t]) return bib_map[t];
        return null;
      };

      if (typeof city._chapter_ref === "string" && city._chapter_ref.trim())
        chap_refs.push(city._chapter_ref.trim());
      if (Array.isArray(city._chapter_refs))
        for (let i = 0; i < city._chapter_refs.length; i++)
          if (city._chapter_refs[i]) chap_refs.push(String(city._chapter_refs[i]).trim());
      for (let i = 0; i < chap_refs.length; i++) {
        if (!chap_seen.has(chap_refs[i])) {
          chap_seen.add(chap_refs[i]);
          dedup_chap_refs.push(chap_refs[i]);
        }
      }

      for (let i = 0; i < raw_tokens.length; i++) {
        let raw_item = String(raw_tokens[i] || "").trim();
        if (!raw_item || raw_item === "viscount_regional" || raw_item === "undefined" || raw_item === "null") continue;

        let raw_upper = raw_item.toUpperCase();
        if (proj_fallbacks[raw_upper]) {
          project_codes.add(raw_upper);
          continue;
        }

        let is_wiki_pipe = /^с\.\s*\||\[https?:\/\//i.test(raw_item);
        let split_items = is_wiki_pipe ? [] : this.splitTopLevelSemicolons(raw_item);
        if (split_items.length > 1) {
          let all_pieces_resolved = true;
          let resolved_pieces = [];

          for (let x = 0; x < split_items.length; x++) {
            let tok = split_items[x].trim();
            if (!tok || tok === "viscount_regional" || tok === "undefined" || tok === "null") continue;
            let tok_upper = tok.toUpperCase();
            if (proj_fallbacks[tok_upper]) {
              project_codes.add(tok_upper);
              continue;
            }
            let hit = resolveTokenDirect(tok);
            if (hit) {
              resolved_pieces.push(hit);
            } else {
              all_pieces_resolved = false;
              break;
            }
          }
          if (all_pieces_resolved && resolved_pieces.length > 0) {
            for (let x = 0; x < resolved_pieces.length; x++) addUnique(resolved_pieces[x]);
            continue;
          }
        }

        let direct_hit = resolveTokenDirect(raw_item);
        if (direct_hit) {
          addUnique(direct_hit);
          continue;
        }

        if (split_items.length === 0) split_items = this.splitTopLevelSemicolons(raw_item);
        for (let x = 0; x < split_items.length; x++) {
          let tok = split_items[x].trim();
          if (!tok || tok === "viscount_regional" || tok === "undefined" || tok === "null") continue;

          let tok_upper = tok.toUpperCase();
          if (proj_fallbacks[tok_upper]) {
            project_codes.add(tok_upper);
            continue;
          }

          let piece_hit = resolveTokenDirect(tok);
          if (piece_hit) addUnique(piece_hit);
          else addUnique(tok);
        }
      }

      if (dedup_chap_refs.length > 0 && concrete.length < 10) {
        let single_empty = (dedup_chap_refs.length === 1 && concrete.length === 0);
        let per_chap_limit = single_empty ? 3 : 2;
        for (let i = 0; i < dedup_chap_refs.length; i++) {
          if (concrete.length >= 10) break;
          let cr = dedup_chap_refs[i];
          let cits = (Array.isArray(chap_primary_map[cr]) && chap_primary_map[cr].length > 0) ?
            chap_primary_map[cr] : chap_map[cr];
          if (Array.isArray(cits) && cits.length > 0) {
            let added_for_cr = 0;
            for (let x = 0; x < cits.length && added_for_cr < per_chap_limit && concrete.length < 10; x++) {
              let before_len = concrete.length;
              addUnique(cits[x]);
              if (concrete.length > before_len) added_for_cr++;
            }
          }
        }
      }

      if (concrete.length === 0) {
        let p_list = Array.from(project_codes);
        if (city.viscount_project && proj_fallbacks[String(city.viscount_project).toUpperCase()])
          p_list.unshift(String(city.viscount_project).toUpperCase());
        for (let i = 0; i < p_list.length; i++)
          if (proj_fallbacks[p_list[i]]) addUnique(proj_fallbacks[p_list[i]]);
      }

      if (concrete.length === 0)
        addUnique(canonical_map.uud || "Reba, Meredith, Femke Reitsma, and Karen C. Seto. \"Spatializing 6,000 Years of Global Urbanization from 3700 BC to AD 2000.\" *Scientific Data*, vol. 3, 2016, art. 160034, [doi:10.1038/sdata.2016.34](https://doi.org/10.1038/sdata.2016.34).");

      //Return statement
      return concrete;
    }


    /**
     * Loads and caches `config/stadester_source_registry.json5`.
     * @alias StadesterSourceMap.loadSourceRegistry
     *
     * @param {string} [arg0_registry_path]
     *
     * @returns {Object}
     */
    static loadSourceRegistry (arg0_registry_path) {
      if (global._cached_stadester_source_registry && !arg0_registry_path)
        return global._cached_stadester_source_registry;

      //Declare local instance variables
      let candidates = [];
      let reg_obj = {
        bib_key_citations: {},
        canonical_db_sources: {},
        chapter_fallback_citations: {},
        chapter_primary_citations: {},
        dataset_tag_citations: {},
        granular_token_citations: {},
        project_fallback_citations: {}
      };
      let reg_path = "";

      if (arg0_registry_path) candidates.push(arg0_registry_path);
      candidates.push(path.join(global.h2 || "./histmap/2.data_cleaning/", "population_Stadester", "config", "stadester_source_registry.json5"));
      candidates.push(path.resolve("histmap/2.data_cleaning/population_Stadester/config/stadester_source_registry.json5"));
      if (typeof __dirname !== "undefined")
        candidates.push(path.join(__dirname, "config", "stadester_source_registry.json5"));

      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i] && fs.existsSync(candidates[i])) {
          reg_path = candidates[i];
          break;
        }
      }

      //Function body
      if (!reg_path) {
        console.error(`[StadesterSourceMap] Source registry not found in candidates: ${candidates.join(", ")}`);
      } else {
        try {
          let raw = fs.readFileSync(reg_path, "utf8");
          reg_obj = (global.JSON5 && typeof global.JSON5.parse === "function") ?
            global.JSON5.parse(raw) : JSON.parse(raw);
          let cit_path = path.join(path.dirname(reg_path), "stadester_source_citations.json");
          if (fs.existsSync(cit_path)) {
            let cit_parsed = JSON.parse(fs.readFileSync(cit_path, "utf8"));
            if (cit_parsed && cit_parsed.granular_token_citations)
              reg_obj.granular_token_citations = cit_parsed.granular_token_citations;
          }
          if (!reg_obj.chapter_primary_citations) reg_obj.chapter_primary_citations = {};
          if (!reg_obj.dataset_tag_citations) reg_obj.dataset_tag_citations = {};
          if (!reg_obj.granular_token_citations) reg_obj.granular_token_citations = {};
        } catch (e) {
          console.error(`[StadesterSourceMap] Failed loading source registry at ${reg_path}:`, e);
        }
      }

      if (!arg0_registry_path && reg_path)
        global._cached_stadester_source_registry = reg_obj;

      //Return statement
      return reg_obj;
    }


    /**
     * Splits a semicolon-delimited citation string only at top-level delimiter boundaries (`depth === 0`),
     * preserving parenthetical and bracketed semicolons.
     * @alias StadesterSourceMap.splitTopLevelSemicolons
     *
     * @param {string} arg0_str
     *
     * @returns {Array<string>}
     */
    static splitTopLevelSemicolons (arg0_str) {
      //Convert from parameters
      let s = String(arg0_str || "");

      //Declare local instance variables
      let cur = "";
      let depth = 0;
      let parts = [];

      //Function body
      for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        if (ch === "(" || ch === "[") {
          depth++;
          cur += ch;
        } else if (ch === ")" || ch === "]") {
          depth = Math.max(0, depth - 1);
          cur += ch;
        } else if (ch === ";" && depth === 0) {
          parts.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
      parts.push(cur);

      //Return statement
      return parts;
    }


    /**
     * Reads an existing `stadester_sources.json` file from `arg0_dir` if present.
     * @alias StadesterSourceMap.readSourceMap
     *
     * @param {string} arg0_dir
     *
     * @returns {Object|null}
     */
    static readSourceMap (arg0_dir) {
      let dir_path = String(arg0_dir || "");
      if (!dir_path) return null;
      let fp = path.join(dir_path, "stadester_sources.json");
      if (!fs.existsSync(fp)) return null;
      try {
        return JSON.parse(fs.readFileSync(fp, "utf8"));
      } catch (e) {
        return null;
      }
    }


    /**
     * Atomically writes `stadester_sources.json` into `arg0_target_dir`.
     * @alias StadesterSourceMap.writeSourceMapAtomic
     *
     * @param {string} arg0_target_dir
     * @param {Object} arg1_source_map
     *
     * @returns {string|null} Written file path
     */
    static writeSourceMapAtomic (arg0_target_dir, arg1_source_map) {
      //Convert from parameters
      let target_dir = String(arg0_target_dir || "");
      let source_map = arg1_source_map;

      //Guard clauses
      if (!target_dir || !source_map || typeof source_map !== "object") return null;

      //Function body
      if (!fs.existsSync(target_dir))
        fs.mkdirSync(target_dir, { recursive: true });
      let out_path = path.join(target_dir, "stadester_sources.json");
      let tmp_path = path.join(target_dir, `stadester_sources.json.tmp_${process.pid}`);
      try {
        fs.writeFileSync(tmp_path, JSON.stringify(source_map, null, 2), "utf8");
        if (fs.existsSync(out_path)) try { fs.unlinkSync(out_path); } catch (e) {}
        fs.renameSync(tmp_path, out_path);
      } catch (e) {
        if (fs.existsSync(tmp_path)) try { fs.unlinkSync(tmp_path); } catch (err) {}
        console.error(`[StadesterSourceMap] Failed writing ${out_path}:`, e);
        return null;
      }

      //Return statement
      return out_path;
    }
  };
}
