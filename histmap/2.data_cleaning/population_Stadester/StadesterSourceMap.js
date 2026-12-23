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
     * Normalises a single resolved citation string, collapsing near-duplicate editions of standard European syntheses
     * and stripping transient chapter prefixes or control whitespace.
     * @alias StadesterSourceMap.canonicaliseCitation
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    static canonicaliseCitation (arg0_str) {
      //Convert from parameters
      let raw = String(arg0_str || "");

      //Declare local instance variables
      let clean = raw.replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();

      //Guard clauses
      if (!clean)
        return "";

      //Function body
      clean = clean.replace(/^\s*chapter\s+gazetteer\s+source:\s*/i, "");
      clean = clean.replace(/^'\s+/, "'").replace(/\. \. \*/g, ". *").replace(/\.\s+\./g, ".");

      if (/^and\s+George\s+Modelski\b/i.test(clean))
        return "Modelski, George. *World Cities: –3000 to 2000*. Faros 2000, 2003, [lccn.loc.gov/2003094994](https://lccn.loc.gov/2003094994).";
      if (/buringh,\s*eltjo/i.test(clean) && /population of european cities from 700 to 2000/i.test(clean))
        return "Buringh, Eltjo. \"The Population of European Cities from 700 to 2000.\" *Research Data Journal for the Humanities and Social Sciences*, vol. 6, no. 1, 2021, pp. 1–18, [doi:10.1163/24523666-06010003](https://doi.org/10.1163/24523666-06010003).";
      if (/de\s+vries,\s*jan/i.test(clean) && /european urbanization,\s*1500/i.test(clean))
        return "de Vries, Jan. *European Urbanization, 1500–1800*. Methuen, 1984, [archive.org/details/europeanurbaniza0000devr](https://archive.org/details/europeanurbaniza0000devr).";
      if (/ros[ée]s,\s*joan\s+r\.,\s*and.*wolf,\s*nikolaus/i.test(clean) && /economic development of europe's regions/i.test(clean))
        return "Rosés, Joan R., and Nikolaus Wolf, editors. *The Economic Development of Europe's Regions: A Quantitative History Since 1900*. Routledge, 2019, [doi:10.4324/9780429449789](https://doi.org/10.4324/9780429449789).";
      if (/chandler,\s*tertius/i.test(clean) && /four thousand years of urban growth/i.test(clean))
        return "Chandler, Tertius. *Four Thousand Years of Urban Growth: An Historical Census*. St. David's University Press, 1987, [archive.org/details/fourthousandyear0000chan](https://archive.org/details/fourthousandyear0000chan).";

      //Return statement
      return clean;
    }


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
     * into deduplicated human-readable academic or census citations, strictly enforcing country scope
     * and rejecting prose fragments.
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
      let bib_map_lower = null;
      let canonical_map = registry.canonical_db_sources || {};
      let chap_map = registry.chapter_fallback_citations || {};
      let chap_primary_map = registry.chapter_primary_citations || {};
      let chap_refs = [];
      let chap_seen = new Set();
      let city_country = String(city.country || "").trim();
      let concrete = [];
      let dataset_tag_map = registry.dataset_tag_citations || {};
      let dedup_chap_refs = [];
      let gran_map = registry.granular_token_citations || {};
      let project_codes = new Set();
      let proj_fallbacks = registry.project_fallback_citations || {};
      let seen = new Set();

      //Function body
      let addUnique = (arg0_s) => {
        if (Array.isArray(arg0_s)) {
          for (let a_i = 0; a_i < arg0_s.length; a_i++) addUnique(arg0_s[a_i]);
          return;
        }
        let s = this.canonicaliseCitation(arg0_s);
        if (!s || this.isMalformedOrProseCitation(s)) return;
        if (!this.isCitationAllowedForCountry(s, city_country)) return;
        if (!this.isCitationAllowedForEra(s, city, city.key || city.name)) return;
        if (!seen.has(s)) {
          seen.add(s);
          concrete.push(s);
        }
      };

      let resolveTokenDirect = function (arg0_tok) {
        let t = String(arg0_tok || "").trim();
        if (!t) return null;
        let t_no_dot = t.replace(/\.+$/, "");
        let t_norm = t.toLowerCase().replace(/[\s-]+/g, "_");
        if (canonical_map[t.toLowerCase()]) return canonical_map[t.toLowerCase()];
        if (canonical_map[t_norm]) return canonical_map[t_norm];
        if (dataset_tag_map[t]) return dataset_tag_map[t];
        if (gran_map[t]) return gran_map[t];
        if (gran_map[t_no_dot]) return gran_map[t_no_dot];
        if (bib_map[t]) return bib_map[t];
        if (!bib_map_lower) {
          bib_map_lower = {};
          let b_keys = Object.keys(bib_map);
          for (let b_i = 0; b_i < b_keys.length; b_i++) bib_map_lower[b_keys[b_i].toLowerCase()] = bib_map[b_keys[b_i]];
        }
        if (bib_map_lower[t.toLowerCase()]) return bib_map_lower[t.toLowerCase()];
        return null;
      };

      let handleCompoundChapterSuffix = (arg0_str) => {
        let m = /^(.*?);\s*chapter\s+gazetteer\s+source:\s*(.+)$/i.exec(arg0_str);
        if (!m) return false;
        let prefix = String(m[1] || "").trim();
        let chap_tail = String(m[2] || "").trim();
        let p_hit = prefix ? resolveTokenDirect(prefix) : null;
        if (p_hit) {
          addUnique(p_hit);
        } else if (prefix && /(\[[^\]]+\]\(https?:\/\/|https?:\/\/|\*[^*]{3,}\*)/.test(prefix) && !this.isMalformedOrProseCitation(prefix)) {
          addUnique(prefix);
        }
        if (chap_tail && !this.isMalformedOrProseCitation(chap_tail))
          addUnique(chap_tail);
        return true;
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
        let raw_item = String(raw_tokens[i] || "").replace(/[\t\r\n]+/g, " ").trim();
        if (!raw_item || raw_item === "viscount_regional" || raw_item === "undefined" || raw_item === "null") continue;

        let raw_upper = raw_item.toUpperCase();
        if (proj_fallbacks[raw_upper]) {
          project_codes.add(raw_upper);
          continue;
        }

        //Expand legacy compound Chandler + Modelski string cleanly into two citations
        if (/chandler,\s*tertius/i.test(raw_item) && /george\s+modelski/i.test(raw_item)) {
          addUnique(canonical_map.chandler || "Chandler, Tertius. *Four Thousand Years of Urban Growth: An Historical Census*. St. David's University Press, 1987, [archive.org/details/fourthousandyear0000chan](https://archive.org/details/fourthousandyear0000chan).");
          addUnique(canonical_map.modelski || "Modelski, George. *World Cities: –3000 to 2000*. Faros 2000, 2003, [lccn.loc.gov/2003094994](https://lccn.loc.gov/2003094994).");
          continue;
        }

        //Handle `<note>; chapter gazetteer source: <MLA-9>` cleanly without leaking raw prose
        if (/chapter\s+gazetteer\s+source:/i.test(raw_item) && handleCompoundChapterSuffix(raw_item))
          continue;

        let direct_hit = resolveTokenDirect(raw_item);
        if (direct_hit) {
          addUnique(direct_hit);
          continue;
        }

        //Never split already-resolved MLA-9 Markdown citations on semicolons
        let is_resolved_mla = /(\[[^\]]+\]\(https?:\/\/|\*[^*]{3,}\*)/.test(raw_item) && !/^[^\s;]{1,32};[^\s;]{1,32}/.test(raw_item);
        if (is_resolved_mla) {
          addUnique(raw_item);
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

        if (split_items.length === 0) split_items = [raw_item];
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

      //Strict chapter fallback ONLY when concrete.length === 0 (never stuff multi-country chapter citations onto cited settlements)
      if (dedup_chap_refs.length > 0 && concrete.length === 0) {
        for (let i = 0; i < dedup_chap_refs.length; i++) {
          let cr = dedup_chap_refs[i];
          let cits = (Array.isArray(chap_primary_map[cr]) && chap_primary_map[cr].length > 0) ?
            chap_primary_map[cr] : chap_map[cr];
          if (Array.isArray(cits) && cits.length > 0) {
            let added_for_cr = 0;
            for (let x = 0; x < cits.length && added_for_cr < 2; x++) {
              let before_len = concrete.length;
              addUnique(cits[x]);
              if (concrete.length > before_len) added_for_cr++;
            }
          }
          if (concrete.length >= 2) break;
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
     * Checks whether a single-country national agency or country-locked statistical work is valid for `arg1_country`.
     * @alias StadesterSourceMap.isCitationAllowedForCountry
     *
     * @param {string} arg0_citation
     * @param {string} arg1_country
     *
     * @returns {boolean}
     */
    static isCitationAllowedForCountry (arg0_citation, arg1_country) {
      //Convert from parameters
      let cit = String(arg0_citation || "");
      let country = String(arg1_country || "").trim();

      //Guard clauses
      if (!cit || !country)
        return true;

      //Declare local instance variables
      let low_ctry = country.toLowerCase();
      let country_rules = [
        { pat: /\b(Statistics Iceland|Hagstofa [ÍI]slands|Population Series of Iceland)\b/i, allowed: ["iceland"] },
        { pat: /\b(Wrigley, E\. A\., and Schofield|Population History of England|Office for National Statistics \(ONS\))(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["united kingdom", "uk", "england", "england and wales", "great britain", "scotland", "wales", "northern ireland", "isle of man", "jersey", "guernsey"] },
        { pat: /\b(Institut national de la statistique et des [ée]tudes [ée]conomiques|INSEE|Statistique g[ée]n[ée]rale de la France)\b/i, allowed: ["france", "french guiana", "guadeloupe", "martinique", "réunion", "reunion", "mayotte", "new caledonia", "french polynesia", "saint pierre and miquelon", "wallis and futuna", "monaco", "algeria"] },
        { pat: /\bHGIS Germany\b/i, allowed: ["germany"] },
        { pat: /\b(Statistisches Bundesamt \(Destatis\)|L[äa]nderrat des Amerikanischen Besatzungsgebiets)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["germany"] },
        { pat: /\bStatistisches Reichsamt\b/i, allowed: ["germany", "poland", "russia", "lithuania", "france", "denmark"] },
        { pat: /\b(Bev[öo]lkerungsgeschichte Deutschlands|Population History of Germany|Pfister.*Fertig|Pfister.*Germany)\b/i, allowed: ["germany"] },
        { pat: /\b(Statistics Poland|G[łl][óo]wny Urz[ąa]d Statystyczny)\b/i, allowed: ["poland", "ukraine", "belarus", "lithuania"] },
        { pat: /\b(Statbel|LOKSTAT|Quetelet Center, Ghent University)\b/i, allowed: ["belgium"] },
        { pat: /\b(Centraal Bureau voor de Statistiek|Statistics Netherlands)\b/i, allowed: ["netherlands", "the netherlands"] },
        { pat: /\bIstituto Nazionale di Statistica \(ISTAT\)|Istituto Centrale di Statistica.*\bISTAT\b|\bISTAT\b/i, allowed: ["italy", "northern italy", "southern italy", "san marino", "vatican city", "croatia", "slovenia", "libya"] },
        { pat: /\b(Statistics Sweden|Statistiska centralbyr[åa]n)\b/i, allowed: ["sweden"] },
        { pat: /\b(Statistics Norway|Statistisk sentralbyr[åa])(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["norway"] },
        { pat: /\b(Statistics Denmark|Danmarks Statistik)\b/i, allowed: ["denmark", "greenland", "faroe islands"] },
        { pat: /\b(Statistics Finland|Tilastokeskus)\b/i, allowed: ["finland"] },
        { pat: /\bStatistik Austria\b/i, allowed: ["austria", "hungary", "czechia", "czech republic", "slovakia", "slovenia", "croatia"] },
        { pat: /\b(Belstat|Minstat Respubliki Belarus|Respubliki Belarus)\b/i, allowed: ["belarus"] },
        { pat: /\b(Derzhkomstat Ukrainy|Derzhstat Ukrainy|State Statistics Service of Ukraine)\b/i, allowed: ["ukraine"] },
        { pat: /\b(Rosstat|Federalnaya sluzhba gosudarstvennoy statistiki|Suzdal Opolye|Russia's Secret Cities)\b|Росстат|Федеральная служба государственной статистики|Часть I:\s*РСФСР/i, allowed: ["russia"] },
        { pat: /\bParming,\s*T[oõ]nu\b.*Estonia|\bPopulation Changes in Estonia\b/i, allowed: ["estonia"] },
        { pat: /\b(?:Yi Dynasty,\s*1392|Demography of Korea:\s*Population Change)\b/i, allowed: ["south korea", "north korea", "korea", "republic of korea", "democratic people's republic of korea"] },
        { pat: /\bAddis Ababa,\s*Ethiopia\b|\bDemisse,\s*Mulugeta\b.*Addis Ababa/i, allowed: ["ethiopia"] },
        { pat: /\bin Tunisia:\s*A decomposition analysis\b|\b(?:Mohamed Amara|Amara,\s*Mohamed)\b.*\bTunisia\b/i, allowed: ["tunisia"] },
        { pat: /\bAccounting for colonial domination in Liberal and Fascist Italy,\s*1912/i, allowed: ["italy", "libya", "eritrea", "somalia", "ethiopia"] },
        { pat: /\bDemographic Features of Kazakhstan\b/i, allowed: ["kazakhstan"] },
        { pat: /\bSabana de Bogot[áa](?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["colombia"] },
        { pat: /\b(Paros|Cyclades|Post-Medieval Greece)\b/i, allowed: ["greece"] },
        { pat: /\b(Byzantine.*Anatolia|Pompeiopolis)\b/i, allowed: ["turkey", "turkey-in-europe", "greece", "cyprus", "northern cyprus"] },
        { pat: /\bSouthern Levant\b/i, allowed: ["israel", "palestine", "holy land", "jordan", "lebanon", "syria"] },
        { pat: /\b(Iraqi [Cc]ities|Urban Planning.*Iraq|Southern Babylonian Landscape|Iraqi archaeological dataset)\b/i, allowed: ["iraq"] },
        { pat: /Lydda's Rural Hinterland|early Tel Aviv|Gaza City|West Bank of Palestine|Ramallah Area|Palestine before the Nakba|Case Study from Israel\/Palestine/i, allowed: ["israel", "palestine", "holy land"] },
        { pat: /\b(?:Central Bureau of Statistics \((?:CBS\),?\s*)?Syria|Statistical Abstract of Syria|Syrian Republic.*Department of Statistics)\b/i, allowed: ["syria", "syrian arab republic"] },
        { pat: /\bDemography of Roman Egypt\b/i, allowed: ["egypt"] },
        { pat: /\b(?:Urban Transformation in Tehran|Necessity Determination of Relocating the Capital City)\b/i, allowed: ["iran"] },
        { pat: /rural in Turkey \(1980/i, allowed: ["turkey", "turkey-in-europe"] },
        { pat: /\b(Ancient Near East|Near East Radiocarbon|archaeo-demographic proxies.*Near East|Holocene [Rr]egional [Pp]opulation [Dd]ynamics.*Near East|Mesopotamia)\b/i, allowed: ["iraq", "syria", "turkey", "turkey-in-europe", "iran", "israel", "palestine", "holy land", "jordan", "lebanon", "cyprus", "northern cyprus", "egypt", "kuwait", "saudi arabia", "bahrain", "qatar", "united arab emirates", "oman", "yemen", "armenia", "azerbaijan", "georgia"] },
        { pat: /\b(Statistics Bureau of Japan|SSDSE-A|National Census of Japan|e-Stat|Population Census of Japan|S[ōo]rifu T[ōo]keikyoku|J[ōo]mon|Archaeological Radiocarbon Database of Japan|Ancient Jomon of Japan)\b/i, allowed: ["japan"] },
        { pat: /\b(Democratic People's Republic of Korea|DPRK|DPR Korea 2008 Population Census|Central Bureau of Statistics.*Pyongyang|The Population of North Korea)\b/i, allowed: ["north korea", "democratic people's republic of korea"] },
        { pat: /\b(KOSIS|KOSTAT|Statistics Korea|Population and Housing Census of the Republic of Korea|(?<!People's\s)Republic of Korea.*Bureau of Statistics)\b/i, allowed: ["south korea", "republic of korea"] },
        { pat: /\b(National Institute of Statistics.*Cambodia|General Population Census of Cambodia|1998 population census in Cambodia)\b/i, allowed: ["cambodia"] },
        { pat: /\b(General Statistics Office of Vietnam|Population and Housing Census(?:es)?.*Viet|Vietnam Population and Housing Censuses|Democratic Republic of Vietnam|Republic of Vietnam.*Statistical Yearbook|Vietnam: Schooling, literacy and fertility census)\b/i, allowed: ["vietnam", "viet nam"] },
        { pat: /\b(History of Bhutan|National Statistics Bureau.*Bhutan)\b/i, allowed: ["bhutan"] },
        { pat: /\b(Department of Census and Statistics.*Sri Lanka|History of Sri Lanka|Dry Zone of Sri Lanka)\b/i, allowed: ["sri lanka"] },
        { pat: /\b(Mughal India|Mughal Empire|Cambridge Economic History of India|Agrarian System of Mughal India)\b/i, allowed: ["india", "pakistan", "bangladesh", "afghanistan"] },
        { pat: /\b(Imperial Gazetteer of India|Narayan,\s*Hriday|Census Operations and Legalization of Caste System in Colonial India)\b/i, allowed: ["india", "pakistan", "bangladesh", "myanmar", "burma"] },
        { pat: /\b(Statistics New Zealand|Stats NZ|Tatauranga Aotearoa|New Zealand Colonial Censuses)\b/i, allowed: ["new zealand"] },
        { pat: /\bAustralian Bureau of Statistics\b/i, allowed: ["australia"] },
        { pat: /\b(Statistics South Africa|Stats SA|Government of South Africa)\b/i, allowed: ["south africa"] },
        { pat: /\b(National Population Commission.*Nigeria|Sokoto Caliphate|Murray Last)\b/i, allowed: ["nigeria", "niger", "cameroon", "benin"] },
        { pat: /\b(Dar Fur|Darfur|O'Fahey)\b/i, allowed: ["sudan", "south sudan", "chad"] },
        { pat: /\b(ANSD|RGPH-5|Agence Nationale de la Statistique et de la D[ée]mographie)\b/i, allowed: ["senegal"] },
        { pat: /\b(?:Authority for Research,?\s+and Conservation of Cultural Heritage \(ARCCH\)|ARCCH)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["ethiopia", "eritrea"] },
        { pat: /\b(?:Schmitt,\s*Robert\s*C\.|Robert\s*C\.\s*Schmitt).*\bHawai['ʻ]?i\b|\bKo'olauloa\b/i, allowed: ["united states", "hawaii"] },
        { pat: /\b(Royal Museum for Central Africa|RMCA Tervuren|ADRAC \/ BantuFirst)\b/i, allowed: ["democratic republic of the congo", "republic of the congo", "congo", "rwanda", "burundi", "gabon", "cameroon", "central african republic", "angola", "equatorial guinea", "uganda", "tanzania", "united republic of tanzania", "zambia", "malawi"] },
        { pat: /\b(Office of the Registrar General & Census Commissioner, India|Registrar General and Census Commissioner of India|Office of the Census Commissioner, India|Census of India Historical Series|Census of India,\s*1872[–-]1941)\b/i, allowed: ["india", "pakistan", "bangladesh", "myanmar", "burma"] },
        { pat: /\bStatistical Centre of Iran\b/i, allowed: ["iran"] },
        { pat: /\bTurkish Statistical Institute\b/i, allowed: ["turkey", "turkey-in-europe"] },
        { pat: /\b(Instituto Nacional de Estad[íi]stica y Geograf[íi]a|INEGI)\b/i, allowed: ["mexico"] },
        { pat: /\b(Santiago de Chile|INE Chile|Archivo Nacional de Chile|Instituto Nacional de Estad[íi]sticas \(INE Chile\)|Censo.*Chile)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["chile"] },
        { pat: /\b(Departamento Administrativo Nacional de Estad[íi]stica|DANE|Independence of Colombia)\b/i, allowed: ["colombia"] },
        { pat: /\b(Instituto Nacional de Estad[íi]stica e Inform[áa]tica|INEI|Censo.*Per[úu])(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["peru"] },
        { pat: /\b(Colonial Elite of Early Caracas|INE Venezuela|Instituto Nacional de Estad[íi]stica \(INE Venezuela\))(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["venezuela"] },
        { pat: /\b(Instituto Nacional de Estad[íi]stica y Censos\s*\(INDEC\)|INDEC\b|Instituto Nacional de Estad[íi]stica y Censos.*Argentina)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["argentina"] },
        { pat: /\b(INEC.*Costa Rica|Instituto Nacional de Estad[íi]stica y Censos.*Costa Rica)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["costa rica"] },
        { pat: /\b(INEC.*Panam[áa]|Instituto Nacional de Estad[íi]stica y Censo.*Panam[áa])(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["panama"] },
        { pat: /\b(?:Panama Canal Zone|Isthmian Canal Commission)\b/i, allowed: ["panama"] },
        { pat: /\b(?:Statistical Institute of Belize|British Honduras)\b/i, allowed: ["belize"] },
        { pat: /\b(?:INE Guatemala|Instituto Nacional de Estad[íi]stica \(INE Guatemala\))(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["guatemala"] },
        { pat: /\bRussian Colonization of the Kazakh Steppe\b/i, allowed: ["kazakhstan"] },
        { pat: /\bBotai and the role of specialized Eneolithic horse pastoralism\b/i, allowed: ["kazakhstan"] },
        { pat: /\bBantu-Speaking Regions of Africa\b/i, allowed: ["democratic republic of the congo", "republic of the congo", "congo", "cameroon", "gabon", "equatorial guinea", "central african republic", "angola", "uganda", "rwanda", "burundi", "kenya", "tanzania", "united republic of tanzania", "zambia", "malawi", "mozambique", "zimbabwe", "botswana", "namibia", "south africa", "lesotho", "eswatini", "swaziland", "comoros"] },
        { pat: /\bchronology of Myanmar\b/i, allowed: ["myanmar", "burma"] },
        { pat: /Population Growth of Indonesia|Java,\s*1795[–-]1880|Biro Pusat Statistik|BPS Indonesia|Urbanization.*Indonesia/i, allowed: ["indonesia"] },
        { pat: /Bolivian Radiocarbon Database|Bolivian Census Microdata|ciudad andina:\s*el caso de la/i, allowed: ["bolivia"] },
        { pat: /Population of the California Indians/i, allowed: ["california"] },
        { pat: /Cities in Revolt:\s*Urban Life in America|Cities in the Wilderness:\s*The First Century of Urban Life in America/i, allowed: ["maine", "new hampshire", "vermont", "massachusetts", "rhode island", "connecticut", "new york", "new jersey", "pennsylvania", "delaware", "maryland", "virginia", "north carolina", "south carolina", "georgia", "district of columbia", "united states"] },
        { pat: /Italian Cities 1300[–-]1800|modern infrastructure in Italy/i, allowed: ["italy", "northern italy", "southern italy", "san marino", "vatican city"] },
        { pat: /The Imperiia Project:\s*A Spatial History of the Russian Empire/i, allowed: ["russia", "ukraine", "belarus", "poland", "finland", "estonia", "latvia", "lithuania", "georgia", "armenia", "azerbaijan", "kazakhstan", "uzbekistan", "turkmenistan", "kyrgyzstan", "tajikistan", "moldova"] },
        { pat: /Historical Knowledge in Uzbekistan|Uzbek National Identity/i, allowed: ["uzbekistan"] },
        { pat: /Maraj[óo] Island|Amazonian Floodplain|Economic Development in Brazil|Colonial Brazil/i, allowed: ["brazil"] },
        { pat: /Āʾīn-i Akbarī|Ain-i-Akbari/i, allowed: ["india", "pakistan", "bangladesh", "afghanistan"] },
        { pat: /R[āa]jagriha:\s*An Early Historic Site in East India/i, allowed: ["india"] },
        { pat: /Otsinka chyselnosti.*Ukrainy|Ukraine Returns and Hromada/i, allowed: ["ukraine"] },
        { pat: /Settler Life Span.*South Africa|Evolution of the South African Population/i, allowed: ["south africa"] },
        { pat: /econom[íi]a peruana en la era moderna/i, allowed: ["peru"] },
        { pat: /pueblos de indios:\s*Nueva Espa[ñn]a/i, allowed: ["mexico"] },
        { pat: /Turco-Mongol Imperial Identity on the Subcontinent/i, allowed: ["india", "pakistan", "afghanistan", "bangladesh"] },
        { pat: /Mongol Withdrawal from Europe in 1242/i, allowed: ["hungary", "poland", "slovakia", "czechia", "czech republic", "austria", "croatia", "romania", "ukraine", "russia"] },
        { pat: /Hierarchical Urban Systems in Soviet Russia/i, allowed: ["russia"] },
        { pat: /Demographic Collapse:\s*Indian Peru/i, allowed: ["peru", "bolivia", "ecuador"] },
        { pat: /Northwest Coast.*1774[–-]1874|Boyd,\s*Robert T\..*Spirit of Pestilence/i, allowed: ["united states", "canada", "washington", "oregon", "british columbia", "alaska", "california"] },
        { pat: /\bA History of British Columbia\b/i, allowed: ["canada", "british columbia"] },
        { pat: /\bColonial Secretary's Office,\s*Newfoundland\b/i, allowed: ["canada", "newfoundland", "newfoundland and labrador"] },
        { pat: /\bThe Dominican Republic:\s*A National History\b/i, allowed: ["dominican republic"] },
        { pat: /\b(Audiencia de Quito|Tyrer|INEC\s+Ecuador|Instituto Nacional de Estad[íi]stica y Censos.*Ecuador|Ecuador.*INEC)(?=$|[^A-Za-z0-9_\u00C0-\u024F])/i, allowed: ["ecuador"] },
        { pat: /\bMalacca Creole Portuguese\b/i, allowed: ["malaysia"] },
        { pat: /\bCitizen-Enhanced Open Science in the Balkans\b/i, allowed: ["serbia"] },
        { pat: /\bKarol Baca-L[óo]pez\b/i, allowed: ["__BLOCK_ALL__"] }
      ];

      //Function body
      for (let i = 0; i < country_rules.length; i++) {
        let r = country_rules[i];
        if (r.pat.test(cit)) {
          //Return statement
          return r.allowed.includes(low_ctry);
        }
      }

      //Return statement
      return true;
    }


    /**
     * Checks whether a modern statistical agency or satellite-grid citation is era-appropriate for `arg1_city`.
     * @alias StadesterSourceMap.isCitationAllowedForEra
     *
     * @param {string} arg0_citation
     * @param {Object} arg1_city
     * @param {string} [arg2_city_key]
     *
     * @returns {boolean}
     */
    static isCitationAllowedForEra (arg0_citation, arg1_city, arg2_city_key) {
      //Convert from parameters
      let cit = String(arg0_citation || "");
      let city = arg1_city || {};
      let city_key = String(arg2_city_key || city.key || city.name || "");

      //Declare local instance variables
      let max_year = -999999;
      let min_year = 999999;
      let us_states_re = /\-(?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia|United States|Canada|Ontario|Quebec|British Columbia|Alberta|Manitoba|Saskatchewan|Nova Scotia|New Brunswick|Newfoundland|Prince Edward Island)$/i;

      //Guard clauses
      if (!cit || !city || typeof city !== "object") return true;

      //Function body
      if (city.population && typeof city.population === "object") {
        let yrs = Object.keys(city.population);
        for (let i = 0; i < yrs.length; i++) {
          let local_yn = Number(yrs[i]);
          if (!Number.isNaN(local_yn)) {
            if (local_yn > max_year) max_year = local_yn;
            if (local_yn < min_year) min_year = local_yn;
          }
        }
      }
      if (max_year <= -999999) {
        let era_ctx = `${city.gazetteer_region || ""} ${city_key}`;
        let infer_rules = [
          { pat: /palaeolithic|mesolithic|pleistocene/i, range: [-30000, -8000] },
          { pat: /(?:^|_)neo(?:$|_)|neolithic|eneolithic|trypillia|chalcolithic/i, range: [-6500, -2200] },
          { pat: /bronze_age|harappan|indus/i, range: [-3000, -1200] },
          { pat: /iron_age|scythian|saka|classical|limes|germania_magna|alpine|roman|hellenistic/i, range: [-1000, 500] },
          { pat: /turkic_migrations_and_islamisation|mediaeval|medieval|mongol_conquest|timurid/i, range: [600, 1500] },
          { pat: /uzbek_khanates|durrani_barakzai|em_england/i, range: [1500, 1850] }
        ];
        for (let i = 0; i < infer_rules.length; i++) {
          if (infer_rules[i].pat.test(era_ctx)) {
            min_year = infer_rules[i].range[0];
            max_year = infer_rules[i].range[1];
            break;
          }
        }
        if (max_year <= -999999) return true;
      }

      let era_rules = [
        { min_max: 1975, pat: /\b(?:GHS-POP|GHS-UCDB)\b/i },
        { min_max: 1804, pat: /\b(?:Sokoto Caliphate|Murray Last)\b/i },
        { min_max: 1850, pat: /\b(?:Krivosheev|Tro[iy]nitsk(?:ii|iy|y)|NKVD)\b|НКВД/i },
        { min_max: 1850, pat: /Frankema,\s*Ewout.*1850[–-]2010/i },
        { max_min: 1200, min_max: 501, pat: /Suzdal Opolye.*900[–-]1150/i },
        { min_max: 501, pat: /\b(?:Zolotoy Ordy|Golden Horde)\b/i },
        { max_min: 1650, min_max: 500, pat: /\b(?:Dynasty of Chernigov,\s*1146|Goroda Polotskoy zemli|Drevnerusskiy|Halytsko-Volynske|Kievan Rus|Karger.*Izyaslavl|Krypiakevych|Tolochko.*feodalnyy)\b/i },
        { max_min: 1815, min_max: 1700, pat: /\bHGIS de las Indias\b/i },
        { max_min: 1825, min_max: 1700, pat: /Bueno,\s*Cosme.*1764[–-]1776/i },
        { max_min: 1534, min_max: 1200, pat: /Hyslop,\s*John\.\s*\*Inka Settlement Planning\*/i },
        { max_min: 1500, pat: /Two thousand years of garden urbanism in the Upper Amazon/i },
        { min_max: 1721, pat: /The Imperiia Project:\s*A Spatial History of the Russian Empire/i },
        { min_max: 1850, pat: /Visions of Justice.*Russian Central Asia/i },
        { min_max: 1730, pat: /Russian Colonization of the Kazakh Steppe/i },
        { min_max: 1979, pat: /Necessity Determination of Relocating the Capital City/i },
        { max_min: -2000, min_max: -4500, pat: /Botai and the role of specialized Eneolithic horse pastoralism/i },
        { max_min: 1750, min_max: 1400, pat: /Southeast Asia in the Age of Commerce,\s*1450[–-]1680/i },
        { min_max: 0, pat: /The Indianized States of Southeast Asia/i },
        { max_min: 1822, min_max: 1500, pat: /The Population of Colonial Brazil/i },
        { max_min: 700, min_max: -100, pat: /Demography of Roman Egypt/i },
        { min_max: 1900, pat: /\b(?:Panama Canal Zone|Isthmian Canal Commission)\b/i },
        { min_max: -500, pat: /Fortifikatsionnye sooruzheniya Tuvy|Xiongnu-Style Urbanisation/i },
        { min_max: 500, pat: /Sidorovskiy arkheologicheskiy kompleks/i },
        { max_min: -1200, pat: /epokhu ranney i sredney bronzy/i },
        { max_min: 1860, min_max: 1500, pat: /Shahjahanabad.*1639|An Atlas of the Mughal Empire|Towns and Cities:\s*Mughal India|Economy of the Mughal Empire|Āʾīn-i Akbarī/i },
        { max_min: 1950, min_max: 1750, pat: /Imperial Gazetteer of India|Census Operations.*Colonial India|Census of India,\s*1872|Census of India,\s*1881/i },
        { max_min: -1000, min_max: -4000, pat: /Ancient Cities of the Indus Valley Civilization|Indus Age:\s*The Beginnings|Mature Harappan/i },
        { max_min: 800, min_max: -300, pat: /Ancient Teotihuacan|Classic Period Teotihuacan/i },
        { max_min: 300, pat: /Ancient Jomon of Japan|J[ōo]mon Population Dynamics|Jomon Subsistence/i },
        { max_min: -4000, pat: /Paleolit Ukrainy|pozdnepaleolitichesk|Upper Palaeolithic|Mapping the Indian Palaeolithic|Since the Pleistocene/i },
        { max_min: 1500, pat: /Late Pleistocene[–-]Holocene Human Population from P/i },
        { max_min: 600, pat: /Holocene Regional Population Dynamics.*Near East|Near East Radiocarbon Dates.*15,000/i },
        { max_min: 1350, min_max: 600, pat: /Turkestan Down to the Mongol Invasion/i },
        { max_min: 1745, min_max: 1600, pat: /Cities in the Wilderness.*1625/i },
        { max_min: 1785, min_max: 1740, pat: /Cities in Revolt.*1743/i },
        { max_min: 1750, min_max: 1500, pat: /Turco-Mongol Imperial Identity on the Subcontinent/i },
        { max_min: 1280, min_max: 1200, pat: /Mongol Withdrawal from Europe in 1242/i },
        { max_min: 1995, min_max: 1890, pat: /Hierarchical Urban Systems in Soviet Russia/i },
        { max_min: 1200, min_max: 1000, pat: /\bDomesday Book \(1086\)/i },
        { max_min: 1914, min_max: 1500, pat: /\b(Bev[öo]lkerungsgeschichte Deutschlands|Population History of Germany|Pfister.*Fertig)\b/i },
        { max_min: 1914, min_max: 1800, pat: /\bHGIS Germany\b/i },
        { max_min: 1944, min_max: 1871, pat: /\bStatistisches Reichsamt\b/i },
        { max_min: 1939, pat: /Drugi Powszechny Spis Ludno[śs]ci/i },
        { min_max: 1945, pat: /\b(?:SSDSE-A|RGPH-5|Africapolis.*(?:1950|2024)|1971 Population Census|1991 Census|1998 [Pp]opulation [Cc]ensus|2001 Census|2006 Population and Housing Census|2010 Census|2011 Census of Population and Housing|Census of India 2011|2014.*Census|2017.*Census|2020 Population Census|2021.*Census|Census 2022|2022.*(?:Population|Housing).*Census|2023.*Recensement|5e Recensement General|Self-Employment Productivity Gap Between Quito and Guayaquil)\b/i }
      ];
      for (let i = 0; i < era_rules.length; i++) {
        let er = era_rules[i];
        if (!er.pat.test(cit)) continue;
        if (er.min_max !== undefined && max_year < er.min_max) return false;
        if (er.max_min !== undefined && min_year > er.max_min) return false;
      }
      if (/(?:Ōshū|Oshu)\s+Fujiwara/i.test(cit) && (!/hiraizumi|iwate|michinoku|tohoku/i.test(city_key) || min_year > 1250 || max_year < 1000)) return false;

      //Universal explicit title date-range era-overlap guard (YYYY–YYYY <= 1945, span <= 450 yrs, +/-80 yr tolerance)
      let title_m = cit.match(/"([^"]{6,})"|\*([^*]{6,})\*/);
      if (title_m) {
        let primary_title = title_m[1] || title_m[2];
        let range_m = primary_title.match(/\b(1[0-9]{3})\s*[–-]\s*(1[0-9]{3})\b/);
        if (range_m) {
          let y1 = Number(range_m[1]);
          let y2 = Number(range_m[2]);
          if (y2 > y1 && y2 <= 1945 && (y2 - y1) <= 450) {
            if (max_year < y1 - 80 || min_year > y2 + 80) return false;
          }
        }
      }

      let geo_ctx = `${city.country || ""} ${city_key}`;
      if (max_year <= 1750 && (/\b(?:United States|Canada)\b/i.test(geo_ctx) || us_states_re.test(city_key)) && /United States Census Bureau|U\.S\. Census|Statistics Canada/i.test(cit)) return false;
      if (max_year <= 1850 && /\b(?:Japan|Korea)\b/i.test(geo_ctx) && /Statistics Bureau of Japan|\bKOSTAT\b|Statistics Korea/i.test(cit)) return false;
      if (max_year <= 1900 && /\bChina\b/i.test(geo_ctx) && /National Bureau of Statistics of China/i.test(cit)) return false;
      if (max_year <= 1850 && /\bMexico\b/i.test(geo_ctx) && /\bINEGI\b/i.test(cit)) return false;

      //Return statement
      return true;
    }


    /**
     * Rejects non-citation prose fragments, broken semicolon halves, and bare placeholder tokens.
     * @alias StadesterSourceMap.isMalformedOrProseCitation
     *
     * @param {string} arg0_str
     *
     * @returns {boolean}
     */
    static isMalformedOrProseCitation (arg0_str) {
      //Convert from parameters
      let s = String(arg0_str || "").trim();

      //Guard clauses
      if (!s || /^[\s.,;:)\]}]+$/.test(s)) return true;
      if (s === "viscount_regional" || s === "undefined" || s === "null" || s === "Unknown") return true;
      if (/Existing\s+Verified\s+Monument\s+Inventory/i.test(s)) return true;
      if (/^(&|and\s+|Note:|References?:|Sources?:|chapter\s+gazetteer\s+source:)/i.test(s)) return true;
      if (/modelled\s+strictly|anchor\s+fortress|South_Asia_Imperial_Anchor|Kokand-era|\bhorizon\.?$/i.test(s)) return true;
      if (/\b(?:Zenodo\s+)?Scholarly\s+(?:Repository|Monograph)\b|\b(?:Scholarly|Academic|Peer-Reviewed)\s+Journal(?!\s+of\b)|\beBooks\b|Internet Archive Research Archive|Internet Archive Historical Studies|\bcitypopulation\.de\b|DOI:%20|doi\.org\/doi:|10\.\d{4,9}\/10\.\d{4,9}\/|doi\.org\/https?:\/\/|10\.5860\/choice\.|\[from old catalog\]|worldcat\.org\/search|scholar\.google\.|researchgate\.net|\bRETRACTED:|\['[^']+'(?:,\s*'[^']+')*\]|\{'[a-z]{2}(?:_[A-Z]{2})?':|(?:^|[^A-Za-z])(?:(?:en|es|fr|de|pt|it|ru|uk|zh|ja|ko|ar|nl|pl|sv|no|da|fi|tr|ca|gl|eu|ro|cs|hu|el|he|id|vi|th)(?:\\?_[A-Z]{2})?|[a-z]{2}\\?_[A-Z]{2})['"]\s*:\s*['"]|', '|https?:\/\/[^/\s]+:\d{2,5}\/|\bproxy\.[a-z0-9.-]+|::|\bvol\.\s*Vol\.|\bno\.\s*ahead\b|\bpp\.\s*0[–-]0\b|<\/?(?:i|b|em|strong|sup|sub)>/i.test(s)) return true;
      if (/\b10\.(?:22271|33545|4236|19044\/esj|15406|11648|5901|26855|46609|36948|47772|46827|36344|5539|17265|25236|24294|5897|47611\/jsrhs|17762\/jaz|53555|47191|21474|9734|18488|55041|35940|70251|9790|48175|56975|52783|55248|55544|31142|15373|29121|70558|62754|23880|37547|59573|70798|30845|29032|34218|20319|69758|63544|70670|62030|51219\/urforum|24297\/jssr|58806\/ijsshmr|69726\/ijlssm|64753|55908|70102|54097|62225|20896|29070|57067|56334|51891|56238|5206\/(?:mirror|tsc)|71281|70267|69760|68050|66871|66558|64823|63468|62604|62131|61838|61796|61707|59075|58970|57033|56578|56442|56397|55737|54660|54254|52941|52096|51473|47264|46799|46787|46291|34257|33422|32996|31901|31893|31703|31435|22533|20534|20431|18483|18063|15640|15273|15173|36719|3968)\b/i.test(s)) return true;
      if (/Central Asian Journal of Social Sciences and History|Annual Methodological Archive Research Review|\bIJRESM\b|International Journal of Research in Engineering,?\s+Science and Management|International Journal of Trend in Scientific Research and Development|Shanlax International Journal|Journal of Cultural Analysis and Social Change|Space and Culture,?\s+India|Journal of Law and Sustainable Development|Knowledgeable Research\b|Journal of Political Stability Archive|Journal of Interdisciplinary Human Studies/i.test(s)) return true;
      let s_no_urls = s.replace(/\[[^\]]+\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)/g, "").replace(/https?:\/\/\S+/g, "");
      if (/openresearch-repository\.anu\.edu\.au/i.test(s_no_urls)) return true;
      if (((s_no_urls.match(/\*/g) || []).length % 2) === 1) return true;

      let has_url_or_ital = /(\[[^\]]+\]\(https?:\/\/|https?:\/\/|\*[^*]{3,}\*)/.test(s);
      let is_clean_archive = /\b(?:Archivo\s+General|Archivo\s+Hist[óo]rico|Archivo\s+Nacional|National\s+Archives|The\s+National\s+Archives|Municipal\s+Archives|Archival|administrative\s+records|Personal\s+communication|NLVNPF|Judicial\s+Dept|CO\s+726|RGADA|TsGIA)\b/i.test(s) && s.length < 240;
      let is_clean_working_paper = /^[^"]+"\S[^"]{10,}\."\s+[^*]*\b(?:Working\s+Paper|Discussion\s+Paper|Preprint)\b.*?\b(?:19|20)\d{2}\.?$/i.test(s) && s.length < 320;

      //Reject archaeological site-size/density notes and descriptive gazetteer paragraphs without URL/italics
      if (!has_url_or_ital && (/^\d+(?:[.\-–+]\d+)?\+?\s*(?:ha|km|m)\b/i.test(s) || /\binh\/ha\b|\bstone-founded\b|\(~[\d,]|\bbaseline\s*\(~|founded\s+c\.|nome\s+capital|walled\s+citadel|fortress-town|cult\s+town|suppl(?:y|ying)\s+[A-Z]|open-air\s+pastoral/i.test(s)))
        return true;

      //Reject lowercase narrative prose fragments while preserving valid lowercase surname prefixes (de, van, von, al-, etc.)
      if (/^[a-z]/.test(s) && !/^(de\s|de\s+la\s|van\s|von\s|al-|el-|ibn\s|la\s|le\s|di\s|da\s|del\s)/i.test(s))
        return true;
      if (/^[a-z]/.test(s) && !has_url_or_ital)
        return true;

      if (s.length < 22 && !has_url_or_ital)
        return true;
      if (!has_url_or_ital && !is_clean_archive && !is_clean_working_paper)
        return true;

      //Return statement
      return false;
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
