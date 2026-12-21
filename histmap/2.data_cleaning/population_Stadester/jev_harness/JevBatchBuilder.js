//Initialise libraries
{
  let fs = require("fs");
  let path = require("path");
  let JSON5 = require("json5");

  /**
   * Constructs read-only, chunked proximity batches for TypeSafe System One (Jev) evaluation:
   * - Pass A: Soft & close-in settlement duplicate pairs ('s-Hertogenbosch/Hertogenbosch, Mühlheim an der Ruhr/Mühlheim, etc.)
   * - Pass B: Empirical toponymy across all 219 benchmark years (10000BC-2026AD)
   * - Pass C: Historical capital-city status across all 219 benchmark years
   *
   * Strictly obeys SC-31 (NO-GEOMETRIC-CLIPPING LAW): spatial lookups are strictly read-only
   * candidate discovery; Jev decides every case individually with zero ahistorical heuristics.
   *
   * @class JevBatchBuilder
   */
  global.JevBatchBuilder = class {
    /**
     * Computes bigram Sørensen-Dice similarity between two normalised stems.
     * @alias JevBatchBuilder.bigramDice
     *
     * @param {string} arg0_a
     * @param {string} arg1_b
     *
     * @returns {number}
     */
    static bigramDice (arg0_a, arg1_b) {
      let a = String(arg0_a || "");
      let b = String(arg1_b || "");
      if (!a || !b) return 0;
      if (a === b) return 1;
      if (a.length < 2 || b.length < 2) return 0;
      let ba = new Map();
      for (let i = 0; i < a.length - 1; i++) {
        let g = a.slice(i, i + 2);
        ba.set(g, (ba.get(g) || 0) + 1);
      }
      let inter = 0;
      for (let i = 0; i < b.length - 1; i++) {
        let g = b.slice(i, i + 2);
        let c = ba.get(g) || 0;
        if (c > 0) {
          inter++;
          ba.set(g, c - 1);
        }
      }
      return (2 * inter) / (a.length - 1 + b.length - 1);
    }


    /**
     * Constructs lightweight capital audit entries combining `00_capitals.json` and `state_capitals.json`.
     * @alias JevBatchBuilder.buildCapitalAuditBatches
     *
     * @param {Array<Object>} arg0_capitals - Parsed `00_capitals.json` + merged `state_capitals.json` entries
     * @param {Array<number>} arg1_benchmark_years
     * @param {Object} [arg2_options]
     *  @param {number} [arg2_options.items_per_batch=15]
     *
     * @returns {Array<Object>}
     */
    static buildCapitalAuditBatches (arg0_capitals, arg1_benchmark_years, arg2_options) {
      //Convert from parameters
      let capitals = Array.isArray(arg0_capitals) ? arg0_capitals : [];
      let benchmark_years = Array.isArray(arg1_benchmark_years) ? arg1_benchmark_years : this.loadBenchmarkYears();
      let options = (arg2_options) ? arg2_options : {};
      let items_per_batch = Number(options.items_per_batch || 15);

      //Declare local instance variables
      let batches = [];
      let by_macro = new Map();
      let sorted_caps = capitals.slice().sort(function (a, b) {
        return String(a.region_shard || "").localeCompare(String(b.region_shard || "")) ||
          String(a.key || "").localeCompare(String(b.key || ""));
      });

      for (let i = 0; i < sorted_caps.length; i++) {
        let mreg = String(sorted_caps[i].region_shard || "GLOBAL").replace(/_\d+\.json$|\.json$/, "");
        if (!by_macro.has(mreg)) by_macro.set(mreg, []);
        by_macro.get(mreg).push(sorted_caps[i]);
      }

      let raw_slices_by_macro = [];
      for (let arr of by_macro.values()) {
        let r_slices = [];
        for (let i = 0; i < arr.length; i += items_per_batch) {
          r_slices.push(arr.slice(i, i + items_per_batch));
        }
        raw_slices_by_macro.push(r_slices);
      }

      let interleaved_slices = [];
      let max_rounds = 0;
      for (let r_arr of raw_slices_by_macro) {
        if (r_arr.length > max_rounds) max_rounds = r_arr.length;
      }
      for (let r_i = 0; r_i < max_rounds; r_i++) {
        for (let m_i = 0; m_i < raw_slices_by_macro.length; m_i++) {
          if (r_i < raw_slices_by_macro[m_i].length) {
            interleaved_slices.push(raw_slices_by_macro[m_i][r_i]);
          }
        }
      }

      //Function body
      for (let i = 0; i < interleaved_slices.length; i++) {
        let slice = interleaved_slices[i];
        let cap_state = [];
        let questions = {};

        for (let x = 0; x < slice.length; x++) {
          let cap = slice[x];
          let cid = `c${x}`;
          let spans = [];
          if (Array.isArray(cap.state_timeline_refs) && cap.state_timeline_refs.length > 0) {
            for (let t_idx = 0; t_idx < cap.state_timeline_refs.length && spans.length < 16; t_idx++) {
              let ref = cap.state_timeline_refs[t_idx];
              let pol = ref.polity ? ref.polity : `State#${ref.sid}`;
              let rcity = ref.city ? ref.city : cap.name;
              spans.push(`${pol} (sid=${ref.sid}, ${ref.start || "?"}..${ref.stop || "2026"}): recorded_capital='${rcity}'`);
            }
          } else if (cap.capital) {
            let cap_dates = Object.keys(cap.capital).sort();
            for (let d_idx = 0; d_idx < cap_dates.length && spans.length < 16; d_idx++) {
              let dk = cap_dates[d_idx];
              spans.push(`${cap.capital[dk]}@${dk}`);
            }
          }
          cap_state.push({
            coords: cap.coords,
            country: cap.country,
            historical_names: Array.isArray(cap.historical_names) ? cap.historical_names.slice(0, 8) : [],
            id: cid,
            key: cap.key,
            name: cap.name,
            spans: spans
          });
          questions[`cap_defect_${cid}`] = {
            type: "noul",
            instructions: `For linked settlement "${cap.name}" (key="${cap.key}", ${cap.country}) with recorded polity-capital spans [${spans.join("; ")}], is there a CONCRETE error: (1) WRONG SETTLEMENT LINK — the recorded_capital in a span is a physically different town/city than "${cap.name}" (e.g. Bannack linked to Butte, Biak-na-Bato linked to Manila, Korucutepe linked to Tyana/Kemerhisar, Rajgir linked to Rajgarh), OR (2) MAJOR DATE ERROR — the span dates are factually wrong by decades/centuries for that polity, OR (3) FABRICATED CAPITAL — the polity never had a capital here? Answer near 0 (valid) if "${cap.name}" IS the modern/historical equivalent of recorded_capital at the same site (e.g. Al-'Arābah al-Madfūnah=Abydos, Bismāyah=Adab, Al-Uqṣur=Thebes, Abu Sîr Banâ=Busiris, Jeju=Tamna, Ganghwa=Goryeo, Afyonkarahisar=Sahip Ataids) and served that polity (including ancient city-states, Egyptian nomes, Korean/Pacific/Indian kingdoms, Anatolian beylics, colonial territories, or rebel/interim governments). Answer near 1 ONLY for a genuine mismatch or major factual error.`
          };
          questions[`cap_cat_${cid}`] = {
            type: "choice",
            instructions: `Classify capital status for ${cid}.`,
            criteria: {
              ok_valid: "Settlement matches recorded_capital (including modern/archaeological equivalents at the same site) and served the named historical polity during roughly those dates",
              wrong_settlement_link: "recorded_capital refers to a physically different town/site than this linked settlement (e.g. Bannack->Butte, Biak-na-Bato->Manila, Korucutepe->Tyana, Rajgir->Rajgarh)",
              correct_span_dates: "Settlement IS the right capital for the named polity, but its recorded start/end dates contain a major factual error",
              remove_false_capital: "The named polity/capital link is completely fabricated and neither this settlement nor an ancient site at its coordinates was ever a capital of that polity"
            }
          };
        }

        batches.push({
          batch_id: `cap_batch_${String(batches.length + 1).padStart(5, "0")}`,
          capitals: slice,
          payload: {
            state: {
              benchmark_range: [benchmark_years[0], benchmark_years[benchmark_years.length - 1]],
              capitals: cap_state
            },
            questions: questions
          }
        });
      }

      //Return statement
      return batches;
    }


    /**
     * Discovers candidate soft and close-in duplicate pairs across loaded records (READ-ONLY)
     * and chunks them into proximity batches (`pairs_per_batch`) for Jev case-by-case decisions.
     * Combines proximity lexical stem/alias/qualifier signals with <=0.5km same-spot overlap
     * and optional pre-flagged audit report pairs.
     * @alias JevBatchBuilder.buildDuplicateProximityBatches
     *
     * @param {Array<Object>} arg0_records - Lightweight index records `{ key, shard, city }`
     * @param {Object} [arg1_options]
     *  @param {number} [arg1_options.pairs_per_batch=12]
     *  @param {Set<string>} [arg1_options.protected_pairs]
     *  @param {Array<string>} [arg1_options.report_pair_strings]
     *
     * @returns {Array<Object>} Array of `{ batch_id, pairs, payload }`
     */
    static buildDuplicateProximityBatches (arg0_records, arg1_options) {
      //Convert from parameters
      let options = (arg1_options) ? arg1_options : {};
      let pairs_per_batch = Number(options.pairs_per_batch || 12);
      let protected_pairs = options.protected_pairs instanceof Set ? options.protected_pairs : new Set();
      let records = Array.isArray(arg0_records) ? arg0_records : [];
      let report_pair_strings = Array.isArray(options.report_pair_strings) ? options.report_pair_strings : [];

      //Declare local instance variables
      let by_key = new Map();
      let candidate_pairs = [];
      let grid = new Map();
      let seen_pair_sigs = new Set();
      let step_deg = 0.35;

      //1. Index lightweight records into read-only 0.35-deg lookup buckets
      for (let i = 0; i < records.length; i++) {
        let r = records[i];
        if (!r || !r.city || !Array.isArray(r.city.coords) || r.city.coords.length < 2) continue;
        let lat = Number(r.city.coords[0]);
        let lon = Number(r.city.coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        by_key.set(r.key, r);
        r._lat = lat;
        r._lon = lon;
        r._full_stem = this.computeFullStem(r.city.name);
        r._soft_stem = this.computeSoftStem(r.city.name);
        r._alt_stems = new Set();
        if (r._full_stem) r._alt_stems.add(r._full_stem);
        if (r._soft_stem) r._alt_stems.add(r._soft_stem);
        if (Array.isArray(r.city.other_names)) {
          for (let x = 0; x < r.city.other_names.length; x++) {
            let fs1 = this.computeFullStem(r.city.other_names[x]);
            let ss1 = this.computeSoftStem(r.city.other_names[x]);
            if (fs1.length >= 3) r._alt_stems.add(fs1);
            if (ss1.length >= 3) r._alt_stems.add(ss1);
          }
        }
        let gx = Math.floor(lon / step_deg);
        let gy = Math.floor(lat / step_deg);
        let bkey = `${gx},${gy}`;
        if (!grid.has(bkey)) grid.set(bkey, []);
        grid.get(bkey).push(i);
      }

      //2. Include any explicit `<->` pairs flagged in proximity_duplicates_report.json
      for (let i = 0; i < report_pair_strings.length; i++) {
        let line = String(report_pair_strings[i] || "");
        let sep_idx = line.lastIndexOf(":");
        let body = sep_idx >= 0 ? line.slice(sep_idx + 1) : line;
        let parts = body.split("<->");
        if (parts.length !== 2) continue;
        let ka = parts[0].replace(/\([^)]*=[^)]*\)$/, "").trim();
        let kb = parts[1].replace(/\([^)]*=[^)]*\)$/, "").trim();
        let ra = by_key.get(ka);
        let rb = by_key.get(kb);
        if (!ra || !rb || ra.key === rb.key) continue;
        let pair_sig = (ra.key < rb.key) ? `${ra.key}|${rb.key}` : `${rb.key}|${ra.key}`;
        if (seen_pair_sigs.has(pair_sig) || protected_pairs.has(pair_sig)) continue;
        seen_pair_sigs.add(pair_sig);
        let dist_km = this.haversineKm([ra._lat, ra._lon], [rb._lat, rb._lon]);
        candidate_pairs.push({
          a: ra,
          b: rb,
          dist_km: Number(dist_km.toFixed(3)),
          match_signal: "audit_report"
        });
      }

      //2b. Same-country exact-normalised-stem & _2/_3 suffix-clone discovery (up to 250 km)
      let stem_buckets = new Map();
      for (let i = 0; i < records.length; i++) {
        let r = records[i];
        if (!r._full_stem || r._full_stem.length < 3 || r._lat === undefined) continue;
        let skey = `${String(r.city.country || "").toLowerCase()}|${r._full_stem}`;
        if (!stem_buckets.has(skey)) stem_buckets.set(skey, []);
        stem_buckets.get(skey).push(r);
      }
      for (let bucket of stem_buckets.values()) {
        if (bucket.length < 2 || bucket.length > 20) continue;
        for (let a_i = 0; a_i < bucket.length; a_i++) {
          for (let b_i = a_i + 1; b_i < bucket.length; b_i++) {
            let ra = bucket[a_i];
            let rb = bucket[b_i];
            let pair_sig = (ra.key < rb.key) ? `${ra.key}|${rb.key}` : `${rb.key}|${ra.key}`;
            if (seen_pair_sigs.has(pair_sig) || protected_pairs.has(pair_sig)) continue;
            let has_suffix = /_\d+$/.test(ra.key) || /_\d+$/.test(rb.key);
            let dist_km = this.haversineKm([ra._lat, ra._lon], [rb._lat, rb._lon]);
            if (dist_km > (has_suffix ? 250.0 : 60.0)) continue;
            seen_pair_sigs.add(pair_sig);
            candidate_pairs.push({
              a: ra,
              b: rb,
              dist_km: Number(dist_km.toFixed(3)),
              match_signal: has_suffix ? "suffix_clone" : "exact_stem_country"
            });
          }
        }
      }

      //3. Compare neighbourhood buckets read-only for close-in, soft-stem, qualifier, or same-spot overlaps
      for (let i = 0; i < records.length; i++) {
        let ra = records[i];
        if (ra._lat === undefined) continue;
        let gx = Math.floor(ra._lon / step_deg);
        let gy = Math.floor(ra._lat / step_deg);

        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            let bucket = grid.get(`${gx + dx},${gy + dy}`);
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              let j = bucket[bi];
              if (j <= i) continue;
              let rb = records[j];

              let pair_sig = (ra.key < rb.key) ? `${ra.key}|${rb.key}` : `${rb.key}|${ra.key}`;
              if (seen_pair_sigs.has(pair_sig) || protected_pairs.has(pair_sig)) continue;

              let dist_km = this.haversineKm([ra._lat, ra._lon], [rb._lat, rb._lon]);
              if (dist_km > 35.0) continue;

              let soft_match = Boolean(ra._soft_stem && rb._soft_stem && ra._soft_stem.length >= 4 && ra._soft_stem === rb._soft_stem);
              let alt_overlap = false;
              if (!soft_match && dist_km <= 25.0) {
                for (let st of ra._alt_stems) {
                  if (st.length >= 4 && rb._alt_stems.has(st)) {
                    alt_overlap = true;
                    break;
                  }
                }
              }

              let stem_contain = false;
              if (!soft_match && !alt_overlap && dist_km <= 10.0 && ra._soft_stem && rb._soft_stem) {
                let min_l = Math.min(ra._soft_stem.length, rb._soft_stem.length);
                if (min_l >= 5 && (ra._soft_stem.startsWith(rb._soft_stem) || rb._soft_stem.startsWith(ra._soft_stem)))
                  stem_contain = true;
              }

              let dice = (dist_km <= 20.0) ?
                this.bigramDice(ra._soft_stem || ra._full_stem, rb._soft_stem || rb._full_stem) : 0;
              let same_spot = dist_km <= 0.5;

              if (!soft_match && !alt_overlap && !stem_contain && dice < 0.72 && !same_spot) continue;
              if (soft_match && dist_km > 25.0 && ra._soft_stem.length < 5) continue;

              seen_pair_sigs.add(pair_sig);
              candidate_pairs.push({
                a: ra,
                b: rb,
                dist_km: Number(dist_km.toFixed(3)),
                match_signal: soft_match ? "soft_stem" :
                  (alt_overlap ? "alias_overlap" :
                    (stem_contain ? "stem_containment" :
                      (same_spot ? "same_spot_0.5km" : "fuzzy_stem")))
              });
            }
          }
        }
      }

      //Sort spatially by region/shard then latitude/longitude so proximity clusters stay together
      candidate_pairs.sort(function (x, y) {
        if (x.a.shard !== y.a.shard) return x.a.shard.localeCompare(y.a.shard);
        if (x.a._lat !== y.a._lat) return x.a._lat - y.a._lat;
        return x.a._lon - y.a._lon;
      });

      let summarizeCity = function (arg0_rec) {
        let c = arg0_rec.city;
        return {
          coords: c.coords,
          country: c.country,
          key: arg0_rec.key,
          name: c.name,
          other_names: Array.isArray(c.other_names) ? c.other_names.slice(0, 8) : [],
          pop_span: c.pop_span || [],
          sample_pops: c.sample_pops || {},
          shard: arg0_rec.shard
        };
      };

      let batches = [];
      for (let i = 0; i < candidate_pairs.length; i += pairs_per_batch) {
        let slice = candidate_pairs.slice(i, i + pairs_per_batch);
        let state_pairs = [];
        let questions = {};

        for (let p_i = 0; p_i < slice.length; p_i++) {
          let pid = `p${p_i}`;
          let item = slice[p_i];
          state_pairs.push({
            a: summarizeCity(item.a),
            b: summarizeCity(item.b),
            dist_km: item.dist_km,
            id: pid,
            signal: item.match_signal
          });
          questions[`same_${pid}`] = {
            type: "noul",
            instructions: `In candidate pair ${pid}, are settlement 'a' and settlement 'b' duplicate records of the SAME historical settlement or municipality — YES for orthographic/prefix/mojibake variants ('s-Hertogenbosch vs Hertogenbosch, Mühlheim an der Ruhr vs Mühlheim, Dania Beach vs Dania), _2/_3 suffix clones, or a pre-1950 indigenous/archaeological name at the exact same location as its modern town (Chunky Choctaw vs Chunky, Donaldsonville River Town vs Donaldsonville, Doña Ana Pueblo vs Doña Ana); NO for distinct settlements, separate compass-prefixed CDPs/suburbs (East Palatka vs Palatka, North/South/Upper/Lower X when distinct communities), distinct twin cities, numbered reserves/sites, or City of London vs London?`
          };
          questions[`act_${pid}`] = {
            type: "choice",
            instructions: `Choose the historically accurate resolution for pair ${pid}.`,
            criteria: {
              merge_keep_a: "Same settlement; retain 'a' as canonical and merge 'b' into 'a'",
              merge_keep_b: "Same settlement; retain 'b' as canonical and merge 'a' into 'b'",
              distinct_keep_both: "Legitimately distinct settlements, twin cities, or numbered entities; keep both separate",
              uncertain_escalate: "Ambiguous historical record; escalate for specialist verification"
            }
          };
          questions[`conf_${pid}`] = {
            type: "score",
            instructions: `Rate historical certainty for pair ${pid} (0=uncertain, 4=certain).`,
            criteria: ["Uncertain", "Low", "Moderate", "High", "Certain"]
          };
          questions[`backfill_${pid}`] = {
            type: "noul",
            instructions: `If pair ${pid} is merged as the same historic settlement (e.g. orthographic/prefix split like 's-Hertogenbosch vs Hertogenbosch or Mühlheim an der Ruhr vs Mühlheim), should pre-1975 historical population years from the merged duplicate that predate the survivor be carried over (true) rather than discarded as an anachronistic modern-suburb merge (false)?`
          };
        }

        batches.push({
          batch_id: `dup_batch_${String(batches.length + 1).padStart(5, "0")}`,
          pairs: slice,
          payload: {
            state: {
              guidance: "Evaluate each settlement pair individually against historical geography. Merge orthographic/prefix/suffix duplicates and identical-site pre-1950 predecessors (keeping the historically canonical name and combining timelines); NEVER merge distinct compass suburbs/CDPs (East Palatka vs Palatka), twin cities, numbered reserves/sites, or City of London vs London.",
              pairs: state_pairs
            },
            questions: questions
          }
        });
      }

      //Return statement
      return batches;
    }


    /**
     * Builds targeted Jev System One batches to flag ANY AND ALL anachronistic indigenous,
     * pre-contact, colonial, or revival toponyms across all 14 macro-regions (`10000 BC - 2026 AD`).
     * Strictly read-only metadata/temporal/lexical discovery (zero geometric shapes; SC-31 compliant).
     * @alias JevBatchBuilder.buildIndigenousToponymyAuditBatches
     *
     * @param {Array<Object>} arg0_records
     * @param {Map<string, Object>} arg1_meta_map
     * @param {Array<number>} arg2_benchmark_years
     * @param {Object} [arg3_options]
     *  @param {number} [arg3_options.items_per_batch=20]
     *  @param {Set<string>} [arg3_options.only_keys]
     *
     * @returns {{ batches: Array<Object>, stats: Object }}
     */
    static buildIndigenousToponymyAuditBatches (arg0_records, arg1_meta_map, arg2_benchmark_years, arg3_options) {
      //Convert from parameters
      let benchmark_years = Array.isArray(arg2_benchmark_years) ? arg2_benchmark_years : this.loadBenchmarkYears();
      let meta_map = arg1_meta_map instanceof Map ? arg1_meta_map : new Map();
      let options = (arg3_options) ? arg3_options : {};
      let items_per_batch = Math.max(1, Number(options.items_per_batch || 20));
      let only_keys = options.only_keys instanceof Set ? options.only_keys : null;
      let records = Array.isArray(arg0_records) ? arg0_records : [];

      //Declare local instance variables
      let candidates = [];
      let colonial_pre_re = /^(?:Saint |San |Santa |Santo |S[aã]o |Fort |Port |New |Mount |Lake |Point |Cape |Camp |Villa |Ciudad |Puerto |Pueblo |Rancho |Hacienda |Estancia |Fazenda |Finca |Colonia |Mission |West |East |North |South |Upper |Lower |Old |Big |Little |Great |White |Red |Black |Blue |Green |Dogtown|Burney|Calistoga|American |Alfred |Warren |Overton |Blythe |Adobe |Canyon$|Buttonwillow|Bodega |Carpinteria)/i;
      let frontier_countries = new Set([
        "botswana", "brunei", "cabo verde", "canary islands", "cape verde", "east timor",
        "faroe islands", "finland", "greenland", "iceland", "madagascar", "mauritius",
        "namibia", "norway", "papua new guinea", "reunion", "réunion", "south africa",
        "sweden", "taiwan", "timor-leste", "zambia", "zimbabwe"
      ]);
      let indig_marker_re = /(?:[ʻʼʔŋ]|x\u0302|\b(?:Paiute|Chashi|Rancheria|Ranchería|Kizh|Tongva|Ohlone|Chumash|Miwok|Pomo|Yokuts|Wintu|Maidu|Karuk|Yurok|Hoopa|Shoshone|Navajo|Apache|Cherokee|Choctaw|Chickasaw|Muscogee|Seminole|Iroquois|Seneca|Mohawk|Oneida|Onondaga|Cayuga|Huron|Wendat|Odawa|Ojibwe|Chippewa|Inuit|Yupik|Alutiiq|Tlingit|Haida|Tsimshian|Salish|Yakama|Nez Perce|Sioux|Lakota|Cheyenne|Blackfoot|Comanche|Caddo|Pawnee|Osage|Oneota|Mississippian|Tupi|Tupiniquim|Guaran[ií]|Kaingang|Carij[oó]|Mapuche|Quechua|Aymara|Aztec|Zapotec|Mixtec|Olmec|Taino|Taíno|Carib|Arawak|M[aā]ori|Pā|Aboriginal|Koori|Noongar|Gadigal|Wurundjeri|Kaurna|Ngunnawal|Ainu|Formosan|S[aá]mi|Guanche|Khoi|Khoisan|Zulu|Xhosa|Payahuunadu|Tovowohomatu|Tkaronto|Mannahatta|Lenapehoking|Warrane|Naarm|Meanjin|Tarndanya|Boorloo|Nipaluna|Kamberra|T[aā]maki|Utqia[gġ]vik|Iqaluit|Gqeberha|Inal[aå]han|K'gari|Godth[aå]b|Frobisher Bay|Port Elizabeth|Nuuk|Te Whanganui|Te Rangatapu|Pindi|Chawše|Puymok|Taa-'at-dvn|Siutcanga|Siakumne|Mogahuilpina|Kalawashaq|Athithuf|Yo'doi|Kachwena|Wínaš|Kajeboogwek|Kikiallus|Asáaqa|Qusqu|Limaq|Karióka|Ogha Po'oge)\b)/i;
      let settler_projs = new Set(["AUSTRAL", "CENTAUR", "JAGUAR", "NICETHI", "PRETA", "QUIPU"]);
      let stats = {
        by_proj: {},
        by_signal: {
          global_last_hn_mismatch_modern: 0,
          modern_indigenous_revival_or_ortho: 0,
          oldworld_indigenous_frontier: 0,
          settler_long_span: 0,
          settler_pre1800_suspect: 0
        },
        candidates_selected: 0,
        records_scanned: records.length
      };

      let parseYr = function (arg0_date) {
        let m = String(arg0_date || "").match(/^(-?\d+)/);
        return m ? parseInt(m[1], 10) : NaN;
      };

      let normLoose = function (arg0_str) {
        return String(arg0_str || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[łŁ]/g, "l")
          .replace(/[øØ]/g, "o")
          .replace(/[đĐ]/g, "d")
          .replace(/ß/g, "ss")
          .replace(/[ʻʼ'’`´\-_.,/()]/g, "")
          .toLowerCase()
          .replace(/\s+/g, "");
      };

      //Function body
      for (let i = 0; i < records.length; i++) {
        let rec = records[i];
        let c = rec && rec.city;
        if (!c) continue;
        if (only_keys && !only_keys.has(rec.key)) continue;

        let pop_yrs = Array.isArray(c.active_years) ? c.active_years : [];
        if (pop_yrs.length === 0 && Array.isArray(c.pop_span) && c.pop_span.length >= 2) {
          pop_yrs = [Number(c.pop_span[0]), Number(c.pop_span[1])];
        }
        if (pop_yrs.length === 0) continue;

        let min_yr = pop_yrs[0];
        let max_yr = pop_yrs[pop_yrs.length - 1];
        let meta = meta_map.get(rec.key) || null;
        let raw_hns = (meta && Array.isArray(meta.historical_names)) ? meta.historical_names : [];
        let sorted_hns = raw_hns
          .filter(function (h) { return h && h.name && h.date; })
          .map(function (h) { return { date: String(h.date).trim(), name: String(h.name).trim(), yr: parseYr(h.date) }; })
          .filter(function (h) { return Number.isFinite(h.yr); })
          .sort(function (a, b) { return a.yr - b.yr; });

        let first_hn = sorted_hns.length > 0 ? sorted_hns[0] : null;
        let last_hn = sorted_hns.length > 0 ? sorted_hns[sorted_hns.length - 1] : null;
        let first_yr = first_hn ? first_hn.yr : NaN;
        let last_yr = last_hn ? last_hn.yr : NaN;
        let c_name = String(c.name || "").trim();
        let m_name = meta ? String(meta.name || "").trim() : "";
        let disp_early = this.resolveToponymAtYear(c, meta, min_yr);
        let disp_late = this.resolveToponymAtYear(c, meta, max_yr);
        let disp_1850 = (min_yr <= 1850 && max_yr >= 1850) ? this.resolveToponymAtYear(c, meta, 1850) : null;
        let disp_1950 = (min_yr <= 1950 && max_yr >= 1950) ? this.resolveToponymAtYear(c, meta, 1950) : null;

        let merged_other = [];
        let seen_other = new Set();
        let pushOther = function (arg0_arr) {
          if (!Array.isArray(arg0_arr)) return;
          for (let x = 0; x < arg0_arr.length; x++) {
            let s = String(arg0_arr[x] || "").trim();
            let low = s.toLowerCase();
            if (!s || seen_other.has(low)) continue;
            seen_other.add(low);
            merged_other.push(s);
          }
        };
        pushOther(c.other_names);
        if (meta) pushOther(meta.other_names);

        let proj = String(rec.proj_code || "").toUpperCase();
        if (!proj) {
          let mreg = String(rec.shard || "").replace(/_\d+\.json$|\.json$/, "").replace(/^\d+_/, "");
          proj = mreg.toUpperCase();
        }
        let ctry = String(c.country || "").trim();
        let ctry_low = ctry.toLowerCase();
        let is_settler = settler_projs.has(proj);
        let diff_c = Boolean(disp_late && c_name && normLoose(disp_late) !== normLoose(c_name));
        let diff_m = Boolean(disp_late && m_name && normLoose(disp_late) !== normLoose(m_name));

        let text_blob = [rec.key, c_name, m_name, disp_early, disp_late]
          .concat(sorted_hns.map(function (h) { return h.name; }), merged_other.slice(0, 10))
          .join(" | ");

        let signals = [];
        if (only_keys) {
          signals.push("explicit_key");
        } else {
          if (
            is_settler &&
            max_yr >= 1800 &&
            (min_yr < 1850 || (Number.isFinite(first_yr) && first_yr < 1850) || diff_c || diff_m || (proj !== "JAGUAR" && sorted_hns.length >= 2))
          ) {
            signals.push("settler_long_span");
            stats.by_signal.settler_long_span++;
          }
          if (
            is_settler &&
            max_yr < 1800 &&
            (colonial_pre_re.test(disp_late) || colonial_pre_re.test(disp_early) || diff_c || diff_m || sorted_hns.length >= 2)
          ) {
            signals.push("settler_pre1800_suspect");
            stats.by_signal.settler_pre1800_suspect++;
          }
          if (
            !is_settler &&
            max_yr >= 1800 &&
            (diff_c || diff_m) &&
            (!Number.isFinite(last_yr) || last_yr < 1920)
          ) {
            let trim_disp = normLoose(disp_late).replace(/(?:zhen|xiang|cun|pu|shi|xian|qu)$/, "");
            let trim_c = normLoose(c_name).replace(/(?:zhen|xiang|cun|pu|shi|xian|qu)$/, "");
            let trim_m = m_name ? normLoose(m_name).replace(/(?:zhen|xiang|cun|pu|shi|xian|qu)$/, "") : trim_c;
            if (trim_disp !== trim_c || trim_disp !== trim_m) {
              signals.push("global_last_hn_mismatch_modern");
              stats.by_signal.global_last_hn_mismatch_modern++;
            }
          }
          if (
            !is_settler &&
            max_yr >= 1800 &&
            (
              (frontier_countries.has(ctry_low) && (min_yr < 1850 || diff_c || diff_m || sorted_hns.length >= 2)) ||
              (proj === "CASTLE" && /chashi|ainu|okhotsk|hokkaido/i.test(text_blob)) ||
              (proj === "POLARIS" && (min_yr < 1750 && /ostrog|yakut|chukchi|evenk|nenets|khanty|mansi|buryat|tuvan|koryak|kamchad|samoyed|chashi|ainu/i.test(text_blob)))
            )
          ) {
            signals.push("oldworld_indigenous_frontier");
            stats.by_signal.oldworld_indigenous_frontier++;
          }
          if (max_yr >= 1800 && indig_marker_re.test(text_blob)) {
            signals.push("modern_indigenous_revival_or_ortho");
            stats.by_signal.modern_indigenous_revival_or_ortho++;
          }
        }

        if (signals.length === 0) continue;

        let sample_pops = c.sample_pops || {};
        let pop_modern = 0;
        for (let [yk, pv] of Object.entries(sample_pops)) {
          if (Number(yk) >= 1950 && Number(pv) > pop_modern) pop_modern = Math.round(Number(pv));
        }

        candidates.push({
          city_name: c_name,
          coords: c.coords,
          country: ctry,
          displayed_1850: disp_1850,
          displayed_1950: disp_1950,
          displayed_early: disp_early,
          displayed_late: disp_late,
          historical_names: sorted_hns.map(function (h) { return { date: h.date, name: h.name }; }),
          is_capital: Boolean(meta && meta.capital && Object.keys(meta.capital).length > 0),
          key: rec.key,
          meta_name: m_name,
          other_names: merged_other.slice(0, 12),
          pop_modern: pop_modern,
          pop_span: [min_yr, max_yr],
          proj_code: proj,
          shard: rec.shard,
          signals: signals
        });
        stats.candidates_selected++;
        stats.by_proj[proj] = (stats.by_proj[proj] || 0) + 1;
      }

      //Sort deterministically by region, country, key so regional clusters stay coherent
      candidates.sort(function (a, b) {
        if (a.proj_code !== b.proj_code) return a.proj_code.localeCompare(b.proj_code);
        if (a.country !== b.country) return a.country.localeCompare(b.country);
        return a.key.localeCompare(b.key);
      });

      let batches = [];
      for (let i = 0; i < candidates.length; i += items_per_batch) {
        let slice = candidates.slice(i, i + items_per_batch);
        let items_state = [];
        let questions = {};

        for (let x = 0; x < slice.length; x++) {
          let it = slice[x];
          let iid = `i${x}`;
          items_state.push({
            city_name: it.city_name,
            coords: it.coords,
            country: it.country,
            displayed_1850: it.displayed_1850,
            displayed_1950: it.displayed_1950,
            displayed_early: it.displayed_early,
            displayed_late: it.displayed_late,
            historical_names: it.historical_names.slice(0, 10),
            id: iid,
            is_capital: it.is_capital,
            key: it.key,
            meta_name: it.meta_name,
            other_names: it.other_names.slice(0, 8),
            pop_modern: it.pop_modern,
            pop_span: it.pop_span,
            region: it.proj_code,
            signals: it.signals
          });

          questions[`anach_${iid}`] = {
            type: "noul",
            instructions: `Does ${iid} ("${it.key}", ${it.country}, span ${it.pop_span[0]}..${it.pop_span[1]}, disp_early="${it.displayed_early}", disp_late="${it.displayed_late}", city_name="${it.city_name}") have an anachronistic indigenous or pre-contact/colonial toponym defect under state.rules? (1=defect, 0=contemporaneous)`
          };

          questions[`cat_${iid}`] = {
            type: "choice",
            instructions: `Classify ${iid} under state.rules.`,
            criteria: {
              ok_valid: "Contemporaneous across all active years",
              indigenous_persists_modern: "Indigenous/archaeological/archaic name persists into colonial/modern era, or wrong modern name",
              colonial_anachronistic_precontact: "Colonial/modern name displayed during pre-contact indigenous phase",
              wrong_era_indigenous_or_revival: "Modern indigenous revival name applied too early, or wrong-era ethnonym",
              needs_both_transitions: "Both pre-contact indigenous phase and colonial/modern transition missing/misaligned"
            }
          };
        }

        batches.push({
          batch_id: `indig_batch_${String(batches.length + 1).padStart(6, "0")}`,
          items: slice,
          payload: {
            state: {
              benchmark_range: [benchmark_years[0], benchmark_years[benchmark_years.length - 1]],
              items: items_state,
              rules: "Evaluate each settlement in items against historical toponymy across its active pop_span [min_yr, max_yr]. Whilst indigenous names MUST be kept during their phase of settlement, contemporaneous names MUST ALWAYS be used. Flag anach=1 ONLY for genuine defects: (A) indigenous_persists_modern: pre-contact indigenous/archaeological/archaic name persists anachronistically into colonial/modern era (max_yr>=1800) instead of transitioning to its contemporaneous colonial/modern town name (e.g. Payahuunadu in 2026 instead of Bishop, Taa-'at-dvn instead of Crescent City, Puymok instead of Corning, Pindi instead of Agua Fria, Wínaš instead of Selah, Kajeboogwek instead of River John, Tupiniquim/Kaingang in 1950/2026), OR canonical modern name itself is wrong/nickname (e.g. Dogtown instead of Bishop); (B) colonial_anachronistic_precontact: colonial/settler/modern name displayed during pre-contact indigenous phase (e.g. Burney, Bodega Bay, Calistoga, Buttonwillow, Carpinteria, Alamo, Alturas, American Falls, Woodside/Filoli before European contact/founding); (C) wrong_era_indigenous_or_revival: modern indigenous revival/reclamation name stamped during colonial era before official renaming (Utqiaġvik before 2016, Iqaluit before 1987, Gqeberha before 2021, Nuuk 1728-1978), or wrong-era ethnonym; (D) needs_both_transitions. Answer anach=0 (ok_valid) when EVERY active era is contemporaneous: pure pre-contact sites ending before colonial arrival (Aulintac 500..1600, Big Pine Paiute Village 1200..1550, Taupatatea Pa 1450..1850), properly transitioning sites (Kou 1150->Honolulu 1809; Warrane 1780->Sydney 1788; Hipuk 1200->Agoura 1928->Agoura Hills 1982), ordinary Old-World local endonyms, and modern towns genuinely retaining an official indigenous name (Anahola, Zuni, Taos, Rotorua, Oaxaca, Wagga Wagga)."
            },
            questions: questions
          }
        });
      }

      //Return statement
      return { batches: batches, stats: stats };
    }


    /**
     * Builds chunked benchmark-year toponymy evaluation batches across all 219 benchmark years
     * (`common/defines/nwm_defines.json5`), covering every active (settlement, era_span) window
     * with `items_per_batch=25` for fast, low-cost System-1 routing.
     * @alias JevBatchBuilder.buildToponymyBenchmarkBatches
     *
     * @param {Array<Object>} arg0_records
     * @param {Map<string, Object>} arg1_meta_map
     * @param {Array<number>} arg2_benchmark_years
     * @param {Object} [arg3_options]
     *  @param {number} [arg3_options.items_per_batch=25]
     *
     * @returns {Array<Object>}
     */
    static buildToponymyBenchmarkBatches (arg0_records, arg1_meta_map, arg2_benchmark_years, arg3_options) {
      //Convert from parameters
      let benchmark_years = Array.isArray(arg2_benchmark_years) ? arg2_benchmark_years : this.loadBenchmarkYears();
      let meta_map = arg1_meta_map instanceof Map ? arg1_meta_map : new Map();
      let options = (arg3_options) ? arg3_options : {};
      let items_per_batch = Number(options.items_per_batch || 25);
      let records = Array.isArray(arg0_records) ? arg0_records : [];

      //Declare local instance variables
      let bench_set = new Set(benchmark_years);
      let candidates = [];

      //Function body
      for (let i = 0; i < records.length; i++) {
        let rec = records[i];
        let c = rec.city;
        if (!c) continue;
        let pop_yrs = Array.isArray(c.active_years) ?
          c.active_years :
          (c.population ? Object.keys(c.population).map(Number).filter(function (y) { return Number.isFinite(y) && Number(c.population[y]) > 0; }) : []);
        if (pop_yrs.length === 0) continue;

        let meta = meta_map.get(rec.key) || null;
        let min_y = Math.min.apply(null, pop_yrs);
        let max_y = Math.max.apply(null, pop_yrs);
        let active_bench = [];
        for (let b_i = 0; b_i < benchmark_years.length; b_i++) {
          let by = benchmark_years[b_i];
          if (by >= min_y && by <= max_y) active_bench.push(by);
        }
        if (active_bench.length === 0 && bench_set.size > 0) continue;

        let segments = [];
        for (let b_i = 0; b_i < active_bench.length; b_i++) {
          let by = active_bench[b_i];
          let disp = this.resolveToponymAtYear(c, meta, by);
          if (segments.length === 0 || segments[segments.length - 1].displayed_name !== disp) {
            segments.push({
              benchmark_years: [by],
              displayed_name: disp,
              first_year: by,
              last_year: by
            });
          } else {
            let last_seg = segments[segments.length - 1];
            last_seg.last_year = by;
            last_seg.benchmark_years.push(by);
          }
        }

        for (let s_i = 0; s_i < segments.length; s_i++) {
          let seg = segments[s_i];
          candidates.push({
            benchmark_years: seg.benchmark_years,
            city_name: String(c.name || ""),
            coords: c.coords,
            country: c.country,
            displayed_name: seg.displayed_name,
            era_span: [seg.first_year, seg.last_year],
            historical_names: (meta && Array.isArray(meta.historical_names)) ? meta.historical_names.slice(0, 6) : [],
            key: rec.key,
            meta_name: meta ? String(meta.name || "") : "",
            other_names: Array.isArray(c.other_names) ? c.other_names.slice(0, 6) : [],
            shard: rec.shard
          });
        }
      }

      candidates.sort(function (a, b) {
        if (a.shard !== b.shard) return a.shard.localeCompare(b.shard);
        let ax = Array.isArray(a.coords) ? Math.floor(Number(a.coords[1] || 0) * 2) : 0;
        let bx = Array.isArray(b.coords) ? Math.floor(Number(b.coords[1] || 0) * 2) : 0;
        if (ax !== bx) return ax - bx;
        let ay = Array.isArray(a.coords) ? Math.floor(Number(a.coords[0] || 0) * 2) : 0;
        let by_c = Array.isArray(b.coords) ? Math.floor(Number(b.coords[0] || 0) * 2) : 0;
        if (ay !== by_c) return ay - by_c;
        return a.era_span[0] - b.era_span[0] || a.key.localeCompare(b.key);
      });

      //Group into proximity-chunked per-region batches first, then round-robin interleave across macroregions
      let by_macro = new Map();
      for (let i = 0; i < candidates.length; i++) {
        let mreg = String(candidates[i].shard || "").replace(/_\d+\.json$|\.json$/, "");
        if (!by_macro.has(mreg)) by_macro.set(mreg, []);
        by_macro.get(mreg).push(candidates[i]);
      }

      let raw_slices_by_macro = [];
      for (let arr of by_macro.values()) {
        let r_slices = [];
        for (let i = 0; i < arr.length; i += items_per_batch) {
          r_slices.push(arr.slice(i, i + items_per_batch));
        }
        raw_slices_by_macro.push(r_slices);
      }

      let interleaved_slices = [];
      let max_rounds = 0;
      for (let r_arr of raw_slices_by_macro) {
        if (r_arr.length > max_rounds) max_rounds = r_arr.length;
      }
      for (let r_i = 0; r_i < max_rounds; r_i++) {
        for (let m_i = 0; m_i < raw_slices_by_macro.length; m_i++) {
          if (r_i < raw_slices_by_macro[m_i].length) {
            interleaved_slices.push(raw_slices_by_macro[m_i][r_i]);
          }
        }
      }

      let batches = [];
      for (let b_idx = 0; b_idx < interleaved_slices.length; b_idx++) {
        let slice = interleaved_slices[b_idx];
        let items_state = [];
        let questions = {};

        for (let x = 0; x < slice.length; x++) {
          let item = slice[x];
          let tid = `t${x}`;
          items_state.push({
            benchmark_count: item.benchmark_years.length,
            city_name: item.city_name || "",
            coords: item.coords,
            country: item.country,
            displayed_name: item.displayed_name,
            era_span: item.era_span,
            historical_names: Array.isArray(item.historical_names) ? item.historical_names.slice(0, 6) : [],
            id: tid,
            key: item.key,
            meta_name: item.meta_name || "",
            other_names: item.other_names
          });
          questions[`defect_${tid}`] = {
            type: "noul",
            instructions: `Does "${item.displayed_name}" (${item.country}, ${item.era_span[0]}..${item.era_span[1]}, modern_name="${item.city_name || item.meta_name || ""}") have a concrete historical toponym defect: (1) indigenous/pre-contact/archaeological name persisting anachronistically into colonial/modern eras after founding/renaming (e.g. Payahuunadu in 1861..2026 instead of Bishop, Taa-'at-dvn in 1853..2026 instead of Crescent City, Pindi in 1750..2026 instead of Agua Fria), (2) anachronistic colonial/Soviet/modern name used before founding/contact (e.g. modern European name in <1 AD antiquity, colonial/settler name pre-1500 in Americas/Oceania, Soviet name pre-1917, modern indigenous revival name before official renaming), (3) English exonym instead of local endonym (Munich/Warsaw/Vienna), (4) non-Latin/mojibake script, administrative wrapper ('City of ...', 'Rural Municipality of ...'), survey code (A061, Site 2), or non-settlement POI? Answer false (0) ONLY when "${item.displayed_name}" is historically contemporaneous across the entire span ${item.era_span[0]}..${item.era_span[1]} (indigenous names ARE valid during their indigenous phase of settlement, and modern towns genuinely retaining an indigenous name are valid).`
          };
          questions[`cat_${tid}`] = {
            type: "choice",
            instructions: `Classify toponym status of ${tid}.`,
            criteria: {
              ok_valid: "Historically contemporaneous local endonym (Latin script) or valid indigenous/type-site name specifically during its attested phase of settlement",
              anachronistic_or_wrong_era: "Name is anachronistic for part or all of this era_span (indigenous/pre-contact name persisting past colonial/modern renaming, colonial/modern name pre-contact/pre-founding, modern indigenous revival name before official renaming, modern European name in antiquity, or Soviet name pre-1917)",
              exonym_wrapper_or_script: "English exonym instead of local endonym, non-Latin script, mojibake, or administrative wrapper ('City of', 'Rural Municipality')",
              poi_or_survey_code: "Non-settlement POI (university, street, farm, hospital) or opaque survey code (A061, Site 2)"
            }
          };
        }

        batches.push({
          batch_id: `topo_batch_${String(batches.length + 1).padStart(6, "0")}`,
          items: slice,
          payload: {
            state: {
              items: items_state,
              rules: "Follow /stadester-fix-toponyms strictly for each item's era_span. Whilst indigenous names must be kept during their phase of settlement, contemporaneous names must always be used. Flag BOTH backward anachronisms (colonial/modern names pre-contact, modern European names in <1 AD antiquity, Soviet names pre-1917) AND forward anachronisms (pre-contact indigenous/archaeological names persisting into colonial/modern eras after founding or renaming, or modern revival names stamped too early), as well as English exonyms, non-Latin/mojibake, admin wrappers, survey codes, or non-settlement POIs."
            },
            questions: questions
          }
        });
      }

      //Return statement
      return batches;
    }


    /**
     * Normalises raw stem preserving river qualifiers for strict stem matching alongside soft stems.
     * @alias JevBatchBuilder.computeFullStem
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    static computeFullStem (arg0_name) {
      return String(arg0_name || "")
        .replace(/\s*\([^)]*\)\s*/g, " ")
        .replace(/_\d+$/g, "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[łŁ]/g, "l")
        .replace(/[øØ]/g, "o")
        .replace(/[đĐ]/g, "d")
        .replace(/ß/g, "ss")
        .replace(/[ıİ]/g, "i")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    }


    /**
     * Computes a soft canonical stem stripping diacritics, articles, river/regional qualifiers,
     * parentheticals, and numeric suffixes (`'s-Hertogenbosch` -> `hertogenbosch`, `Mühlheim an der Ruhr` -> `muhlheim`).
     * @alias JevBatchBuilder.computeSoftStem
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    static computeSoftStem (arg0_name) {
      let s = String(arg0_name || "").trim();
      if (!s) return "";

      s = s.replace(/\s*\([^)]*\)\s*/g, " ")
        .replace(/_\d+$/g, "")
        .replace(/^(?:'s-|s'-|t'-|d'|l'|el-|al-|st\.?\s+|saint[e]?\s+|san\s+|santa\s+|santo\s+|s[aã]o\s+|bad\s+|neu\s+|alt\s+|gro[ßs]\s+|klein\s+)/i, "")
        .replace(/\s+(?:an\s+der|am|auf\s+der|bei|im|in\s+der|ob\s+der|unter\s+der|vor\s+der|zu|zur|sur|sous|les|en|on|upon|by|in|at|of|de\s+la|del|de|da|do|das|dos)\s+.*$/i, "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[łŁ]/g, "l")
        .replace(/[øØ]/g, "o")
        .replace(/[đĐ]/g, "d")
        .replace(/ß/g, "ss")
        .replace(/[ıİ]/g, "i")
        .replace(/ue/gi, "u")
        .replace(/ae/gi, "a")
        .replace(/oe/gi, "o")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      return s;
    }


    /**
     * Computes exact surface haversine distance in km between two `[lat, lng]` coordinate pairs.
     * @alias JevBatchBuilder.haversineKm
     *
     * @param {Array<number>} arg0_a
     * @param {Array<number>} arg1_b
     *
     * @returns {number}
     */
    static haversineKm (arg0_a, arg1_b) {
      let toRad = function (d) { return (d * Math.PI) / 180; };
      let lat1 = Number(arg0_a[0]);
      let lon1 = Number(arg0_a[1]);
      let lat2 = Number(arg1_b[0]);
      let lon2 = Number(arg1_b[1]);
      let dLat = toRad(lat2 - lat1);
      let dLon = toRad(lon2 - lon1);
      let sa = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return 6371.0 * 2.0 * Math.atan2(Math.sqrt(sa), Math.sqrt(1 - sa));
    }


    /**
     * Loads all 219 canonical benchmark years from `common/defines/nwm_defines.json5`.
     * @alias JevBatchBuilder.loadBenchmarkYears
     *
     * @param {string} [arg0_defines_path]
     *
     * @returns {Array<number>}
     */
    static loadBenchmarkYears (arg0_defines_path) {
      let def_path = arg0_defines_path ? path.resolve(arg0_defines_path) :
        path.resolve("common/defines/nwm_defines.json5");

      if (fs.existsSync(def_path)) {
        let parsed = JSON5.parse(fs.readFileSync(def_path, "utf8"));
        if (Array.isArray(parsed.years) && parsed.years.length > 0)
          return parsed.years.slice().sort(function (a, b) { return a - b; });
      }

      let out = [];
      for (let y = -10000; y <= 1700; y += 100) out.push(y);
      for (let y = 1710; y <= 1950; y += 10) out.push(y);
      for (let y = 1951; y <= 2026; y += 1) out.push(y);

      return out;
    }


    /**
     * Resolves a settlement's displayed toponym at a specific benchmark year `arg2_year`
     * using `city_metadata` `historical_names` + base `name`.
     * @alias JevBatchBuilder.resolveToponymAtYear
     *
     * @param {Object} arg0_city
     * @param {Object|null} arg1_meta
     * @param {number} arg2_year
     *
     * @returns {string}
     */
    static resolveToponymAtYear (arg0_city, arg1_meta, arg2_year) {
      let city = arg0_city || {};
      let meta = arg1_meta;
      let year = Number(arg2_year);

      if (!meta || !Array.isArray(meta.historical_names) || meta.historical_names.length === 0)
        return String(city.name || "");

      let best = null;
      let best_frac = -1e18;
      for (let i = 0; i < meta.historical_names.length; i++) {
        let h = meta.historical_names[i];
        if (!h || !h.name) continue;
        let parts = String(h.date || "").split(".");
        let yr_frac = Number(parts[0]) + (Number(parts[1] || 1) - 1) / 12.0;
        if (Number.isFinite(yr_frac) && yr_frac <= year + 0.5 && yr_frac > best_frac) {
          best_frac = yr_frac;
          best = String(h.name);
        }
      }

      return best || String(meta.historical_names[0].name || city.name || "");
    }
  };
}
