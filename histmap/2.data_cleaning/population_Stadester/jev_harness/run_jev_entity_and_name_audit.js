//TypeSafe Jev Harness for Stadestér 2.0 Debug-Name Remediation & Non-Discrete Regional/Nomadic Entity Removal
//Strictly enforces <= 1,00% deletion budget via JevRegressionGuard, Tier-0 capital protection,
//SC-31 (no geometric clipping), zero citation scrambling, and full 3-way + city_metadata sync.

let crypto = require("crypto");
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

require("./JevApiClient.js");
require("./JevRegressionGuard.js");
let { StadesterShardStreamUtils } = require("../stadester_shard_stream_utils.js");

let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");

let EXACT_DEBUG_LOWER = new Set([
  "0", "deleted", "empty", "error", "false", "missing", "n/a",
  "no more", "no_more", "no_name", "noname", "none", "null",
  "placeholder", "removed", "settlement", "tbd", "true", "undefined",
  "unidentified", "unknown", "unnamed", "untitled"
]);

let EXACT_DEBUG_CS = new Set(["NA", "NaN", "NONE", "NULL", "TODO", "TBD"]);

let DEBUG_PATTERN_RE = /(?:^shp_\d+|^mr\s+\d+_|^sitionn_|^cavidade\s+[a-z0-9]+_\d+|\bno[_\s]more\b|rymska_imperiya|\uFFFD|\?|^site\s*\d+$|^point\s*\d+$|^cluster\s*\d+$|^node\s*\d+$|^feature\s*\d+$|^bwc\s*#\d+$|^unnamed\b|^untitled\b|#\d+$)/i;

let MOJIBAKE_RE = /(?:√[Ö∏]|â€“|â€”|â€™|Ã[¤¶¼©¨§]|\\u00|&amp;|&quot;)/;
let DIGRAPH_GLITCH_RE = /^(?:OE|AE|UE)[a-z]/;
let UNDERSCORE_RE = /_/;
let ISO_CLUSTER_CODE_RE = /^(?:[A-Z]{2,4}[-_\s]\d{1,5}[a-z]?|[A-Z]\d{3,}[A-Za-z0-9-]*|[A-Z]-\d{1,3}-[IVX]+|[A-Z]{1,3}\d{2,3}\s*\([^)]+\))$/;

let CITY_STATE_COUNTRIES = new Set([
  "andorra", "aruba", "bahrain", "barbados", "belize", "bermuda", "curacao",
  "cyprus", "djibouti", "dominica", "gibraltar", "grenada", "guam", "guatemala",
  "guernsey", "hong kong", "isle of man", "jersey", "kuwait", "liechtenstein",
  "luxembourg", "macao", "macau", "malta", "mexico", "monaco", "nauru",
  "palau", "panama", "qatar", "samoa", "san marino", "singapore", "tonga",
  "tuvalu", "vatican", "vatican city"
]);

let PROTECTED_DISCRETE_SETTLEMENT_KEYS = new Set([
  "Bairon et ses environs-France",
  "Barrow (Ribble Valley-United Kingdom",
  "Barrow Island-Australia",
  "Barrow upon Soar-United Kingdom",
  "Barrow upon Trent-United Kingdom",
  "Beylik-Turkey",
  "Big Island Lake Cree Territory-Canada",
  "Bilgola Plateau-Australia",
  "Clans-France",
  "Desert Springs-Australia",
  "Ferschweiler Plateau, Nusbaum-Germany",
  "Great Barrow-United Kingdom",
  "Heybridge Basin-United Kingdom",
  "Highland Valley-Australia",
  "Houmt Bedouin-Tunisia",
  "Kipchak-Uzbekistan",
  "Kostoľany pod Tribečom-Slovakia",
  "Lake Worth Corridor-Florida",
  "Le Plateau-Canada",
  "North Snyderville Basin-Utah",
  "Palm Desert Country-California",
  "Plateau d'Hauteville-France",
  "Plateau de Diesse-Switzerland",
  "Plateau-des-Petites-Roches-France",
  "South Snyderville Basin-Utah",
  "St Georges Basin - Sanctuary Point (Metro)-Australia",
  "St Georges Basin-Australia",
  "Tatar-Uzbekistan",
  "Tundra-India",
  "Wamuran Basin-Australia",
  "Éclans-Nenon-France"
]);

let VERIFIED_STUB_DELETE_OVERRIDES = [
  { cats: ["hist_ethnonym_group", "cjk_tribal_regional"], country: "China", key: "Tufan-China", name: "Tufan", reason: "Tibetan Empire macro-polity stub" },
  { cats: ["country_or_paren_stub"], country: "Sudan", key: "(Nd-36-B/8-S-1)-Sudan_2", name: "Sudan_2", reason: "Nubian survey grid code stub" },
  { cats: ["country_or_paren_stub"], country: "Sudan", key: "(Nd-36-B/8-X-3)-Sudan_2", name: "Sudan_2", reason: "Nubian survey grid code stub" },
  { cats: ["unrecoverable_debug_stub"], country: "Algeria", key: "Unnamed settlement near Bir el Kerma, Algeria-Algeria", name: "Unnamed settlement near Bir el Kerma", reason: "Unrecoverable unnamed stub" },
  { cats: ["unrecoverable_debug_stub"], country: "Algeria", key: "Unnamed settlement near Meğana, Algeria-Algeria", name: "Unnamed settlement near Meğana", reason: "Unrecoverable unnamed stub" },
  { cats: ["unrecoverable_debug_stub"], country: "Libya", key: "Unnamed villa-Libya (5)", name: "Unnamed villa", reason: "Unrecoverable unnamed stub" }
];

let VERIFIED_EXPLICIT_RENAMES = {
  "Bryanâ€“College Station-Texas": "Bryan–College Station",
  "Dutse_2-Nigeria": "Dutse",
  "Lafia_2-Nigeria": "Lafia",
  "NA (Papuan Peninsula & Milne Bay)-Papua New Guinea": "Sanaroa Island",
  "Oberschlake #1-Ohio": "Oberschlake",
  "ZK001 (Mabyanamatshwaana)-South Africa": "Mabyanamatshwaana"
};

let REGIONAL_NOMADIC_RULES = [
  {
    cat: "tribe_nomad_clan",
    re: /\b(?:tribes?|tribal|nomads?|nomadic|pastoralists?|hordes?|confederac(?:y|ies)|confederations?|clans?|peoples?|folk|ethnos|bedouin|tuareg|herders?|wanderers?|migratory|roving)\b/i
  },
  {
    cat: "hist_ethnonym_group",
    hist_only: true,
    re: /\b(?:tufan|tubo|xiongnu|rouran|gokturks?|khitans?|jurchens?|oirats?|scythians?|sarmatians?|pechenegs?|cumans?|kipchaks?|khazars?|avars?|huns?|alans?|tanguts?|mongols?|tatars?|kalmyks?|nogais?|kazakhs?|kirghiz|samoyeds?|tungus|evenks?|buryats?|yakuts?|berbers?|apaches?|comanches?|sioux|navajos?|iroquois|cherokees?|mapuches?|guaranis?|inuits?|caribs?|arawaks?)\b/i
  },
  {
    cat: "polity_macro",
    re: /\b(?:empires?|kingdoms?|sultanates?|caliphates?|khanates?|khaganates?|chiefdoms?|dynast(?:y|ies)|principality|principalities|duch(?:y|ies)|margraviate|electorate|archduchy|viceroyalty|emirates?|beyliks?|pashaliks?|despotates?|satrap(?:y|ies)|voivodeships?|eyalets?|vilayets?|sanjaks?|xuanweishisi|duhu\s?fu|zongguanfu|protectorates?|autonomous\s+region|united\s+counties|military\s+areas?|dominions?|realms?|commonwealths?|republics?|federations?)\b/i
  },
  {
    cat: "region_macro",
    re: /\b(?:regions?|provinces?|territor(?:y|ies)|hinterlands?|borderlands?|frontiers?|steppes?|deserts?|plateaus?|basins?|lowlands?|highlands?|tundra|taiga|savanna|archipelagos?|peninsulas?|watersheds?|corridors?|environs|vicinity|place\s+near|plain\s+of|plains\s+of|valley\s+of|desert\s+of|steppe\s+of|basin\s+of|mountains?\s+of|islands?\s+of|coast\s+of|country\s+of|land\s+of|lands\s+of|area\s+of|zone\s+of|district\s+of|province\s+of|region\s+of)\b/i
  },
  {
    cat: "arch_non_settlement",
    re: /\b(?:culture|complex|horizon|tradition|assemblage|industry|survey\s+area|site\s+cluster|archaeological\s+zone|necropolis|tumul(?:us|i)|kurgans?|barrows?|mound\s+group|rock\s*shelter|petroglyphs?|quarries?|burials?|tombs?|cemeter(?:y|ies)|untitled\s+path|unnamed\s+place|unnamed\s+fort|unnamed\s+\d+|new\s+kingdom\s+mine|old\s+kingdom\s+burials|new\s+kingdom\s+houses|middle\s+kingdom\s+town|rymska_imperiya)\b/i
  },
  {
    cat: "cjk_tribal_regional",
    check_other: true,
    re: /(?:諸部|诸部|宣慰使司|都護府|都护府|部落|游牧|汗國|汗国|王國|王国|帝國|帝国|高原|草原|沙漠|盆地)/
  },
  {
    cat: "country_or_paren_stub",
    re: /^(?:[A-Za-z][A-Za-z\s'-]{2,}_\d+|\((?:n\.d\.|n\.n\.|n\.c\.|unorg\.|nd|nn)\).*)$/i
  }
];


/**
 * Deterministically proposes a clean replacement name for a debug, underscore, mojibake, or digraph-glitched name.
 *
 * @param {Object} arg0_rec
 *
 * @returns {{ proposed: string|null, rule: string, alt_pool: Array<string> }}
 */
function buildNameRepairProposal (arg0_rec) {
  //Convert from parameters
  let rec = arg0_rec;

  //Declare local instance variables
  let alt_pool = [];
  let ctry = String(rec.country || "").trim();
  let key = String(rec.key || "").trim();
  let name = String(rec.name || "").trim();
  let others = Array.isArray(rec.other_names) ? rec.other_names : [];
  let seen = new Set();

  //Function body
  //Collect clean Latin-script alternatives from other_names
  for (let i = 0; i < others.length; i++) {
    let raw_on = String(others[i] || "").replace(/\s+NO[_\s]MORE\b/gi, "").trim();
    if (!raw_on || isDebugOrNullName(raw_on)) continue;
    if (MOJIBAKE_RE.test(raw_on)) continue;
    //Prefer Latin-script alternatives first
    let low = raw_on.toLowerCase();
    if (!seen.has(low) && /[A-Za-z\u00C0-\u024F]/.test(raw_on)) {
      seen.add(low);
      alt_pool.push(raw_on);
    }
  }

  //Check parenthetical real name inside key, e.g. "ZK001 (Mabyanamatshwaana)-South Africa"
  let paren_m = /\(([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F\s'-]{2,})\)/.exec(key);
  if (paren_m) {
    let cand = paren_m[1].trim();
    if (!isDebugOrNullName(cand) && !/^(?:n\.d\.|n\.n\.|n\.c\.|unorg\.|agglom|metro|sap\s+\d+)/i.test(cand)) {
      if (!seen.has(cand.toLowerCase())) {
        seen.add(cand.toLowerCase());
        alt_pool.unshift(cand);
      }
    }
  }

  //Case 1: No_more / debug primary with real Latin other_names
  if (isDebugOrNullName(name)) {
    if (alt_pool.length > 0) {
      return { alt_pool: alt_pool.slice(0, 6), proposed: alt_pool[0], rule: "promote_latin_other_name" };
    }
    return { alt_pool: [], proposed: null, rule: "unrecoverable_debug_stub" };
  }

  //Case 2: Mojibake repair
  if (MOJIBAKE_RE.test(name)) {
    let fixed = name
      .replace(/â€“/g, "–")
      .replace(/â€”/g, "—")
      .replace(/â€™/g, "’")
      .replace(/√Ö/g, "Å")
      .replace(/√∏/g, "ø")
      .replace(/_/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (fixed && fixed !== name && !MOJIBAKE_RE.test(fixed)) {
      return { alt_pool: alt_pool.slice(0, 4), proposed: fixed, rule: "fix_mojibake" };
    }
  }

  //Case 3: Turkish/German/Turkic OE/AE/UE uppercase-digraph transliteration glitch (e.g. OErencik -> Örencik)
  if (DIGRAPH_GLITCH_RE.test(name)) {
    //First check if an exact umlaut match already exists in other_names
    for (let i = 0; i < alt_pool.length; i++) {
      let a = alt_pool[i];
      if (/^[ÖÄÜ]/.test(a)) {
        return { alt_pool: alt_pool.slice(0, 4), proposed: a, rule: "digraph_from_other_names" };
      }
    }
    let turkish_like = /^(?:Turkey|Turkmenistan|Azerbaijan|Cyprus|Uzbekistan|Kazakhstan|Kyrgyzstan|Germany|Austria|Switzerland|Hungary|Finland|Sweden|Estonia)$/i.test(ctry);
    if (turkish_like) {
      let fixed = name
        .replace(/^OE/, "Ö")
        .replace(/^AE/, "Ä")
        .replace(/^UE/, "Ü")
        .replace(/oe/g, "ö")
        .replace(/ue/g, "ü");
      if (ctry.toLowerCase() === "germany" || ctry.toLowerCase() === "austria" || ctry.toLowerCase() === "switzerland") {
        //Only replace initial digraph for German unless confirmed by Jev
        fixed = name.replace(/^OE/, "Ö").replace(/^AE/, "Ä").replace(/^UE/, "Ü");
      }
      return { alt_pool: alt_pool.slice(0, 4), proposed: fixed, rule: "digraph_umlaut_repair" };
    }
  }

  //Case 4: Raw underscores in display name
  if (UNDERSCORE_RE.test(name)) {
    //Norwegian archaeological house-pit suffixes like "Gressbakken Nò_Hus 21" -> "Gressbakken Nò" or base from other_names
    let hus_m = /^(.+?)_(?:Hus|Tuft|Mound|Midden|PS\d+|\d+)\b.*$/i.exec(name);
    if (hus_m && hus_m[1].trim().length >= 3) {
      let base = hus_m[1].replace(/_/g, " ").trim();
      return { alt_pool: alt_pool.slice(0, 4), proposed: base, rule: "strip_arch_feature_suffix" };
    }
    //Trailing _2 / _3 on a real town name like "Azare_2" -> "Azare" (NOT country stubs like "Sudan_2")
    let num_m = /^(.+?)_\d+$/.exec(name);
    if (num_m) {
      let stem = num_m[1].trim();
      if (stem.toLowerCase() === ctry.toLowerCase()) {
        return { alt_pool: alt_pool.slice(0, 4), proposed: null, rule: "country_num_stub" };
      }
      if (stem.length >= 3 && !isDebugOrNullName(stem)) {
        return { alt_pool: alt_pool.slice(0, 4), proposed: stem.replace(/_/g, " ").trim(), rule: "strip_trailing_disambig_num" };
      }
    }
    let spaced = name.replace(/\s*_\s*/g, " ").replace(/\s+/g, " ").trim();
    if (spaced && spaced !== name && !isDebugOrNullName(spaced)) {
      return { alt_pool: alt_pool.slice(0, 4), proposed: spaced, rule: "replace_underscores_with_space" };
    }
  }

  //Case 5: Pure code with parenthetical real name (e.g. ZK001 -> Mabyanamatshwaana)
  if (ISO_CLUSTER_CODE_RE.test(name) && alt_pool.length > 0) {
    return { alt_pool: alt_pool.slice(0, 4), proposed: alt_pool[0], rule: "promote_real_name_over_code" };
  }

  //Return statement
  return { alt_pool: alt_pool.slice(0, 4), proposed: null, rule: "inspect_only" };
}


/**
 * Builds chunked Jev System One batches for Pass 1 (non-discrete regional/nomadic entity classification).
 *
 * @param {Array<Object>} arg0_candidates
 * @param {number} [arg1_batch_size=15]
 *
 * @returns {Array<Object>}
 */
function buildEntityClassificationBatches (arg0_candidates, arg1_batch_size) {
  //Convert from parameters
  let batch_size = Math.max(1, Number(arg1_batch_size || 15));
  let candidates = Array.isArray(arg0_candidates) ? arg0_candidates : [];

  //Declare local instance variables
  let batches = [];

  //Function body
  for (let i = 0; i < candidates.length; i += batch_size) {
    let slice = candidates.slice(i, i + batch_size);
    let items_state = [];
    let questions = {};

    for (let x = 0; x < slice.length; x++) {
      let c = slice[x];
      let cid = `e${x}`;
      items_state.push({
        coords: c.coords,
        country: c.country,
        id: cid,
        is_capital: c.is_cap,
        key: c.key,
        max_pop: c.max_pop,
        name: c.name,
        other_names: c.other_names.slice(0, 6),
        pop_span: [c.min_yr, c.max_yr],
        region: c.region,
        triggers: c.cats
      });

      questions[`cls_${cid}`] = {
        type: "choice",
        instructions: `Classify record ${cid} ("${c.name}", key="${c.key}", country="${c.country}", years=${c.min_yr}..${c.max_yr}, max_pop=${c.max_pop}, other_names=${JSON.stringify(c.other_names.slice(0, 5))}) for a historical point-settlement gazetteer.`,
        criteria: {
          discrete_settlement: "A genuine discrete town, city, village, fortified citadel/town, oasis settlement, or fixed habitation site — INCLUDING real towns/cities whose name happens to contain geographic or political words (e.g. Empire-California, Republic-Missouri, Federation-Australia, Dominion-Canada, Valley City, Batu Caves-Malaysia, Cape Town, Hunter-New York, Kickapoo Tribal Center, Citadel of the Ho Dynasty, Canton-Ohio, Beiting-China).",
          non_discrete_regional_or_nomadic: "NOT a discrete settlement: a nomadic tribe, pastoralist confederacy, or ethnonym group (e.g. Tufan Tribes / 吐蕃諸部, Jiannan Tribes), a macro-polity/empire/kingdom/regional province/pacification commission/protectorate (e.g. Tufan, Tufan Xuanweishisi, Anbei_Hedong_North, Nata Pre-Columbian Chiefdom, United Counties of Stormont, Abuja Military Areas), a broad geographic region/landform/steppe/desert/basin/survey zone, a non-habitation tomb/burial/mine/quarry/GIS path/shapefile dump (Untitled Path, Old Kingdom Burials, New Kingdom Mine, Rymska_imperiya_... #877), or an unrecoverable unnamed debug/country stub (NA-Israel, Unnamed 10, (n.d.)-Benin_2, (n.c.)-DRC, Sudan_2 survey grid code with no real town name).",
          ambiguous_keep: "Genuinely ambiguous or uncertain whether it represents a discrete settlement versus a regional entity — err on the side of keeping."
        }
      };

      questions[`del_prob_${cid}`] = {
        type: "noul",
        instructions: `Probability (0=definitely keep discrete settlement, 1=definitely remove non-discrete regional/nomadic/non-settlement/unrecoverable stub) that ${cid} ("${c.name}" in ${c.country}) is NOT a discrete point settlement and MUST be removed.`
      };
    }

    batches.push({
      batch_id: `ent_batch_${String(batches.length + 1).padStart(4, "0")}`,
      items: slice,
      payload: {
        state: {
          items: items_state,
          task: "Classify whether each Stadestér gazetteer record is a discrete settlement or a non-discrete regional/nomadic/macro-polity/non-habitation/unrecoverable stub."
        },
        questions: questions
      }
    });
  }

  //Return statement
  return batches;
}


/**
 * Builds chunked Jev System One batches for Pass 2 (debug-name, underscore, mojibake, and digraph-glitch repair).
 *
 * @param {Array<Object>} arg0_candidates
 * @param {number} [arg1_batch_size=15]
 *
 * @returns {Array<Object>}
 */
function buildNameRepairBatches (arg0_candidates, arg1_batch_size) {
  //Convert from parameters
  let batch_size = Math.max(1, Number(arg1_batch_size || 15));
  let candidates = Array.isArray(arg0_candidates) ? arg0_candidates : [];

  //Declare local instance variables
  let batches = [];

  //Function body
  for (let i = 0; i < candidates.length; i += batch_size) {
    let slice = candidates.slice(i, i + batch_size);
    let items_state = [];
    let questions = {};

    for (let x = 0; x < slice.length; x++) {
      let c = slice[x];
      let nid = `n${x}`;
      let alts = Array.isArray(c.alt_pool) ? c.alt_pool.slice(0, 4) : [];
      items_state.push({
        alt_pool: alts,
        coords: c.coords,
        country: c.country,
        current_name: c.name,
        id: nid,
        key: c.key,
        max_pop: c.max_pop,
        other_names: c.other_names.slice(0, 8),
        proposed_name: c.proposed,
        rule: c.rule
      });

      let criteria = {
        keep_current: `Keep current_name ("${c.name}") unchanged because it is already a valid genuine toponym (e.g. Greek Aegina, Japanese Ueno, English/French place name, or authentic spelling).`,
        delete_unrecoverable: `Unrecoverable empty debug/placeholder/GIS-code stub with NO valid settlement name anywhere in other_names (e.g. NA, Untitled Path, Unnamed 10, MR 09_, Shp_067, Rymska_imperiya_... #877, Sudan_2 survey grid code).`
      };
      if (c.proposed) {
        criteria.use_proposed = `Replace current_name ("${c.name}") with proposed_name ("${c.proposed}") — e.g. promoting a real recorded Latin settlement name over No_more, repairing Turkish/German OE/AE/UE umlaut glitch like OErencik->Örencik or OEmerköy->Ömerköy, fixing mojibake, or removing raw underscores/_Hus suffix.`;
      }
      for (let a = 0; a < alts.length; a++) {
        if (alts[a] !== c.proposed) {
          criteria[`use_alt_${a}`] = `Replace current_name ("${c.name}") with alternative "${alts[a]}" from recorded other_names (better canonical settlement name than proposed_name).`;
        }
      }

      questions[`act_${nid}`] = {
        type: "choice",
        instructions: `Select the best canonical naming action for ${nid} (key="${c.key}", current="${c.name}", proposed="${c.proposed || ""}", country="${c.country}", coords=${JSON.stringify(c.coords)}, other_names=${JSON.stringify(c.other_names.slice(0, 6))}).`,
        criteria: criteria
      };

      questions[`conf_${nid}`] = {
        type: "noul",
        instructions: `Confidence (0..1) that the chosen action for ${nid} is historically and toponymically accurate.`
      };
    }

    batches.push({
      batch_id: `name_batch_${String(batches.length + 1).padStart(4, "0")}`,
      items: slice,
      payload: {
        state: {
          items: items_state,
          task: "Verify settlement name repairs (debug placeholders like No_more, mojibake, raw underscores, and OE/AE/UE ASCII-umlaut transliteration glitches)."
        },
        questions: questions
      }
    });
  }

  //Return statement
  return batches;
}


/**
 * Executes Jev batches in parallel with durable JSONL checkpoint resume.
 *
 * @param {Object} arg0_client
 * @param {Array<Object>} arg1_batches
 * @param {number} arg2_concurrency
 * @param {string} arg3_ckpt_path
 *
 * @returns {Promise<Array<Object>>}
 */
async function executeBatchesParallel (arg0_client, arg1_batches, arg2_concurrency, arg3_ckpt_path) {
  //Convert from parameters
  let batches = arg1_batches;
  let ckpt_path = path.resolve(arg3_ckpt_path);
  let client = arg0_client;
  let concurrency = Math.min(16, Math.max(1, Number(arg2_concurrency || 12)));

  //Declare local instance variables
  let cursor = 0;
  let pending_indices = [];
  let prior = new Map();
  let results = new Array(batches.length);

  //Function body
  if (fs.existsSync(ckpt_path)) {
    let lines = fs.readFileSync(ckpt_path, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      let s = lines[i].trim();
      if (!s) continue;
      try {
        let obj = JSON.parse(s);
        if (obj && obj.batch_id) prior.set(obj.batch_id, obj.resp);
      } catch (e) {}
    }
  }

  for (let i = 0; i < batches.length; i++) {
    let b = batches[i];
    if (prior.has(b.batch_id)) {
      results[i] = { batch_id: b.batch_id, from_checkpoint: true, resp: prior.get(b.batch_id) };
    } else {
      pending_indices.push(i);
    }
  }

  if (pending_indices.length === 0) {
    return results;
  }

  fs.mkdirSync(path.dirname(ckpt_path), { recursive: true });
  let completed_live = 0;

  let worker = async function () {
    for (let step = 0; step < pending_indices.length; step++) {
      let my_pos = cursor;
      if (my_pos >= pending_indices.length) break;
      cursor++;
      let b_idx = pending_indices[my_pos];
      let b = batches[b_idx];
      let resp = await client.evaluate(b.payload);
      results[b_idx] = { batch_id: b.batch_id, from_checkpoint: false, resp: resp };
      fs.appendFileSync(ckpt_path, JSON.stringify({ batch_id: b.batch_id, resp: resp }) + "\n", "utf8");
      completed_live++;
      if (completed_live % 20 === 0 || completed_live === pending_indices.length) {
        console.log(`[JevEntityAudit] Progress ${completed_live}/${pending_indices.length} live batches (spent=\$${client.ledger.total_spent_usd.toFixed(5)}).`);
      }
    }
  };

  let workers = [];
  let n_workers = Math.min(concurrency, pending_indices.length);
  for (let w = 0; w < n_workers; w++) workers.push(worker());
  await Promise.all(workers);
  client.saveLedger();

  //Return statement
  return results;
}


/**
 * Extracts normalized choice/noul answers from a Jev System One response object.
 *
 * @param {Object} arg0_resp
 *
 * @returns {Object}
 */
function extractAnswers (arg0_resp) {
  let r = arg0_resp || {};
  return r.answers || r.results || r.outputs || {};
}


/**
 * Checks whether a display string is a debug/null/placeholder token.
 *
 * @param {string} arg0_name
 *
 * @returns {boolean}
 */
function isDebugOrNullName (arg0_name) {
  let s = String(arg0_name || "").trim();
  if (!s) return true;
  if (EXACT_DEBUG_CS.has(s)) return true;
  if (EXACT_DEBUG_LOWER.has(s.toLowerCase())) return true;
  if (DEBUG_PATTERN_RE.test(s)) return true;
  return false;
}


/**
 * Loads Tier-0 capital keys from `00_capitals.json` and `state_capitals.json` so capitals are strictly protected.
 *
 * @param {string} arg0_dv_meta_dir
 *
 * @returns {Set<string>}
 */
function loadProtectedCapitalKeys (arg0_dv_meta_dir) {
  //Convert from parameters
  let meta_dir = path.resolve(arg0_dv_meta_dir);

  //Declare local instance variables
  let cap_keys = new Set();
  let cap_meta_path = path.join(meta_dir, "00_capitals.json");
  let state_cap_path = path.join(path.dirname(path.dirname(meta_dir)), "state_capitals.json");

  //Function body
  if (fs.existsSync(cap_meta_path)) {
    let raw = JSON.parse(fs.readFileSync(cap_meta_path, "utf8"));
    let arr = Array.isArray(raw) ? raw : (raw.entries || Object.values(raw));
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].key) cap_keys.add(arr[i].key);
    }
  }
  if (fs.existsSync(state_cap_path)) {
    let sc = JSON.parse(fs.readFileSync(state_cap_path, "utf8"));
    let entries = Object.values(sc);
    for (let i = 0; i < entries.length; i++) {
      let e = entries[i];
      if (!e || e.acapital || !Array.isArray(e.timeline)) continue;
      for (let x = 0; x < e.timeline.length; x++) {
        if (e.timeline[x] && e.timeline[x].key) cap_keys.add(e.timeline[x].key);
      }
    }
  }

  //Return statement
  return cap_keys;
}


/**
 * Parses CLI flags cleanly without switch statements.
 *
 * @param {Array<string>} arg0_argv
 *
 * @returns {Object}
 */
function parseArgs (arg0_argv) {
  let args = Array.isArray(arg0_argv) ? arg0_argv : [];
  let opts = {
    apply: false,
    classify: false,
    concurrency: 12,
    mock: false,
    plan: false,
    smoke_test: false
  };
  for (let i = 0; i < args.length; i++) {
    let tok = String(args[i] || "");
    if (tok === "--apply") opts.apply = true;
    else if (tok === "--classify") opts.classify = true;
    else if (tok === "--mock") opts.mock = true;
    else if (tok === "--plan") opts.plan = true;
    else if (tok === "--smoke-test") opts.smoke_test = true;
    else if (tok.startsWith("--concurrency=")) opts.concurrency = Math.min(16, Math.max(1, Number(tok.slice(14)) || 12));
  }
  return opts;
}


/**
 * Scans all 58 Stadestér shards cleanly one by one to construct Pool A (name repairs) and Pool B (entity removals).
 *
 * @param {string} arg0_visu_dir
 * @param {Set<string>} arg1_cap_keys
 *
 * @returns {{ total_settlements: number, name_pool: Array<Object>, entity_pool: Array<Object>, shard_files: Array<Object> }}
 */
function scanCandidatesStreaming (arg0_visu_dir, arg1_cap_keys) {
  //Convert from parameters
  let cap_keys = arg1_cap_keys;
  let visu_dir = path.resolve(arg0_visu_dir);

  //Declare local instance variables
  let entity_pool = [];
  let { shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
  let name_pool = [];
  let total_settlements = 0;

  //Function body
  for (let s = 0; s < shard_files.length; s++) {
    let sf = shard_files[s];
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    let keys = Object.keys(obj);

    for (let i = 0; i < keys.length; i++) {
      let key = keys[i];
      let c = obj[key];
      if (!c || typeof c !== "object") continue;
      total_settlements++;

      let name = String(c.name || "").trim();
      let country = String(c.country || "").trim();
      let region = String(c.region || "").trim();
      let other_names = Array.isArray(c.other_names)
        ? c.other_names.map((x) => String(x || "").trim()).filter(Boolean)
        : [];
      let pop = c.population || {};
      let pop_yrs = Object.keys(pop).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      let min_yr = pop_yrs.length > 0 ? pop_yrs[0] : 0;
      let max_yr = pop_yrs.length > 0 ? pop_yrs[pop_yrs.length - 1] : 0;
      let max_pop = 0;
      for (let y = 0; y < pop_yrs.length; y++) {
        let pv = Number(pop[String(pop_yrs[y])]) || 0;
        if (pv > max_pop) max_pop = pv;
      }
      let is_cap = Boolean(c.is_capital || cap_keys.has(key));
      let is_hist_only = max_yr < 1950;

      let base_rec = {
        coords: Array.isArray(c.coords) ? [Number(Number(c.coords[0]).toFixed(4)), Number(Number(c.coords[1]).toFixed(4))] : [],
        country: country,
        is_cap: is_cap,
        key: key,
        max_pop: Math.round(max_pop),
        max_yr: max_yr,
        min_yr: min_yr,
        name: name,
        other_names: other_names.slice(0, 12),
        region: region,
        shard: sf.fn
      };

      // Pool A: Name defect candidates (debug/null, mojibake, underscore, OE/AE/UE digraph, code with parenthetical name)
      let is_dbg = isDebugOrNullName(name);
      let is_moji = MOJIBAKE_RE.test(name);
      let is_us = UNDERSCORE_RE.test(name);
      let is_dg = DIGRAPH_GLITCH_RE.test(name);
      let is_code_with_paren = ISO_CLUSTER_CODE_RE.test(name) && /\([A-Za-z\u00C0-\u024F]{3,}/.test(key);

      if (is_dbg || is_moji || is_us || is_dg || is_code_with_paren) {
        let prop = buildNameRepairProposal(base_rec);
        name_pool.push(Object.assign({}, base_rec, {
          alt_pool: prop.alt_pool,
          proposed: prop.proposed,
          rule: prop.rule
        }));
      }

      // Pool B: Non-discrete regional / nomadic / macro-polity / non-habitation / stub candidates
      let cats = [];
      for (let r = 0; r < REGIONAL_NOMADIC_RULES.length; r++) {
        let rule = REGIONAL_NOMADIC_RULES[r];
        if (rule.hist_only && !is_hist_only) continue;
        let hit = rule.re.test(name);
        if (!hit && rule.check_other) {
          hit = other_names.some((on) => rule.re.test(on));
        }
        if (hit) cats.push(rule.cat);
      }

      let name_l = name.toLowerCase();
      let ctry_l = country.toLowerCase();
      if (name_l && ctry_l && name_l === ctry_l && !CITY_STATE_COUNTRIES.has(ctry_l)) {
        cats.push("bare_country_match");
      }
      // Also catch "(n.d.)"/"(n.n.)"/"(n.c.)"/"(unorg.)" keys whose name became the country or stub
      if (/^\((?:n\.d\.|n\.n\.|n\.c\.|unorg\.|village de mineurs)/i.test(key)) {
        if (!cats.includes("country_or_paren_stub")) cats.push("country_or_paren_stub");
      }
      // Unrecoverable debug/code stubs with ZERO clean other_names (like NA-Israel, Untitled Path, Unnamed 10, MR 09_, Shp_067, Uga 507)
      if (is_dbg && !other_names.some((on) => !isDebugOrNullName(on) && /[A-Za-z\u00C0-\u024F]{2,}/.test(on))) {
        cats.push("unrecoverable_debug_stub");
      }
      // Exclude Uga 507 / Ken 386 / Caf 44 unless truly non-discrete — wait, let Jev check pure ISO3-digit stubs?
      // No, those are 2025 GHSL modern settlements (pop 10k-18k in Uganda/Kenya/CAR), NOT regional/nomadic! Do NOT send them to deletion!

      if (cats.length > 0 && !is_cap) {
        entity_pool.push(Object.assign({}, base_rec, { cats: cats }));
      }
    }

    obj = null;
    if (typeof global.gc === "function") global.gc();
  }

  //Return statement
  return {
    entity_pool: entity_pool,
    name_pool: name_pool,
    shard_files: shard_files,
    total_settlements: total_settlements
  };
}


/**
 * Synchronises ALL partitioned `city_metadata/*.json` shards, `city_metadata_manifest.json`,
 * AND monolithic `city_metadata.json` after applying verified deletions and renames.
 *
 * @param {string} arg0_dv_dir
 * @param {Set<string>} arg1_delete_keys
 * @param {Map<string, string>} arg2_rename_map
 * @param {Set<string>} arg3_cap_keys
 *
 * @returns {Object}
 */
function syncAllCityMetadata (arg0_dv_dir, arg1_delete_keys, arg2_rename_map, arg3_cap_keys) {
  //Convert from parameters
  let cap_keys = arg3_cap_keys;
  let delete_keys = arg1_delete_keys;
  let dv_dir = path.resolve(arg0_dv_dir);
  let rename_map = arg2_rename_map;

  //Declare local instance variables
  let meta_dir = path.join(dv_dir, "city_metadata");
  let man_path = path.join(meta_dir, "city_metadata_manifest.json");
  let mono_path = path.join(dv_dir, "city_metadata.json");
  let stats = {
    meta_files_updated: 0,
    meta_hist_repaired: 0,
    meta_names_repaired: 0,
    meta_others_cleaned: 0,
    meta_removed: 0,
    mono_removed: 0,
    mono_repaired: 0,
    total_partitioned_entries: 0
  };

  let cleanMetaRecord = function (arg0_m) {
    let m = arg0_m;
    let changed = false;
    let k = String(m.key || "");
    let target_name = rename_map.get(k) || null;

    if (target_name) {
      if (m.name !== target_name) {
        m.name = target_name;
        stats.meta_names_repaired++;
        changed = true;
      }
      if (Array.isArray(m.historical_names)) {
        for (let h = 0; h < m.historical_names.length; h++) {
          let hn = m.historical_names[h];
          if (hn && (isDebugOrNullName(hn.name) || MOJIBAKE_RE.test(String(hn.name || "")) || DIGRAPH_GLITCH_RE.test(String(hn.name || "")) || UNDERSCORE_RE.test(String(hn.name || "")))) {
            if (hn.name !== target_name) {
              hn.name = target_name;
              stats.meta_hist_repaired++;
              changed = true;
            }
          }
        }
      }
    } else {
      //Even if not in rename_map, repair any stray debug name inside metadata using its own clean other_names
      if (isDebugOrNullName(m.name)) {
        let clean_other = Array.isArray(m.other_names)
          ? m.other_names.find((on) => !isDebugOrNullName(on) && /[A-Za-z\u00C0-\u024F]{2,}/.test(String(on)))
          : null;
        if (clean_other) {
          let clean_s = String(clean_other).replace(/\s+NO[_\s]MORE\b/gi, "").trim();
          m.name = clean_s;
          stats.meta_names_repaired++;
          changed = true;
          if (Array.isArray(m.historical_names)) {
            for (let h = 0; h < m.historical_names.length; h++) {
              if (m.historical_names[h] && isDebugOrNullName(m.historical_names[h].name)) {
                m.historical_names[h].name = clean_s;
                stats.meta_hist_repaired++;
              }
            }
          }
        }
      }
      //Also repair debug historical_names when m.name itself is clean
      if (!isDebugOrNullName(m.name) && Array.isArray(m.historical_names)) {
        for (let h = 0; h < m.historical_names.length; h++) {
          if (m.historical_names[h] && isDebugOrNullName(m.historical_names[h].name)) {
            m.historical_names[h].name = m.name;
            stats.meta_hist_repaired++;
            changed = true;
          }
        }
      }
    }

    //Clean debug tokens and " NO MORE" suffixes from other_names
    if (Array.isArray(m.other_names) && m.other_names.length > 0) {
      let cleaned = [];
      let seen_o = new Set();
      if (m.name) seen_o.add(String(m.name).trim().toLowerCase());
      let other_changed = false;
      for (let i = 0; i < m.other_names.length; i++) {
        let orig = String(m.other_names[i] || "").trim();
        let stripped = orig.replace(/\s+NO[_\s]MORE\b/gi, "").trim();
        if (!stripped || isDebugOrNullName(stripped)) {
          other_changed = true;
          continue;
        }
        if (stripped !== orig) other_changed = true;
        let low = stripped.toLowerCase();
        if (seen_o.has(low)) {
          if (orig.toLowerCase() === low) other_changed = true;
          continue;
        }
        seen_o.add(low);
        cleaned.push(stripped);
      }
      if (other_changed) {
        m.other_names = cleaned;
        stats.meta_others_cleaned++;
        changed = true;
      }
    }

    return changed;
  };

  //1. Update all partitioned city_metadata/*.json shards + manifest
  if (fs.existsSync(meta_dir)) {
    let man = fs.existsSync(man_path) ? JSON.parse(fs.readFileSync(man_path, "utf8")) : { shards: [] };
    let meta_files = fs.readdirSync(meta_dir).filter((f) => f.endsWith(".json") && !f.includes("manifest")).sort();
    let shard_counts = new Map();
    let shard_hashes = new Map();

    for (let i = 0; i < meta_files.length; i++) {
      let mf = meta_files[i];
      let mp = path.join(meta_dir, mf);
      let raw_str = fs.readFileSync(mp, "utf8");
      let arr = JSON.parse(raw_str);
      if (!Array.isArray(arr)) continue;

      let changed = false;
      let out_arr = [];

      for (let x = 0; x < arr.length; x++) {
        let m = arr[x];
        if (!m || !m.key) { out_arr.push(m); continue; }
        if (delete_keys.has(m.key) && !cap_keys.has(m.key)) {
          stats.meta_removed++;
          changed = true;
          continue;
        }
        if (cleanMetaRecord(m)) changed = true;
        out_arr.push(m);
      }

      let final_str = raw_str;
      if (changed) {
        final_str = JSON.stringify(out_arr, null, 2);
        StadesterShardStreamUtils.atomicWriteSync(mp, final_str);
        stats.meta_files_updated++;
      }
      shard_counts.set(mf, out_arr.length);
      shard_hashes.set(mf, crypto.createHash("sha256").update(final_str).digest("hex"));
    }

    let sum_all = 0;
    if (Array.isArray(man.shards)) {
      for (let i = 0; i < man.shards.length; i++) {
        let sh = man.shards[i];
        if (shard_counts.has(sh.file)) {
          sh.count = shard_counts.get(sh.file);
          sh.sha256 = shard_hashes.get(sh.file);
        }
        sum_all += Number(sh.count || 0);
      }
    }
    let now_iso = new Date().toISOString();
    man.generated_at_gmt0 = now_iso;
    man.updated_at_gmt0 = now_iso;
    man.total_entries = sum_all;
    man.total_records = sum_all;
    stats.total_partitioned_entries = sum_all;
    StadesterShardStreamUtils.atomicWriteSync(man_path, JSON.stringify(man, null, 2));
  }

  //2. Update monolithic legacy fallback city_metadata.json identically
  if (fs.existsSync(mono_path)) {
    let mono_arr = JSON.parse(fs.readFileSync(mono_path, "utf8"));
    if (Array.isArray(mono_arr)) {
      let mono_changed = false;
      let out_mono = [];
      for (let i = 0; i < mono_arr.length; i++) {
        let m = mono_arr[i];
        if (!m || !m.key) { out_mono.push(m); continue; }
        if (delete_keys.has(m.key) && !cap_keys.has(m.key)) {
          stats.mono_removed++;
          mono_changed = true;
          continue;
        }
        if (cleanMetaRecord(m)) {
          stats.mono_repaired++;
          mono_changed = true;
        }
        out_mono.push(m);
      }
      if (mono_changed) {
        StadesterShardStreamUtils.atomicWriteSync(mono_path, JSON.stringify(out_mono, null, 2));
      }
    }
  }

  //Return statement
  return stats;
}


/**
 * Applies verified deletions, renames, and other_names debug-stripping across all 58 shards,
 * mirroring atomically across visu_dir, transform_dir, and dv_dir WITHOUT touching .source or stadester_sources.json.
 *
 * @param {Object} arg0_cfg
 * @param {Set<string>} arg1_delete_keys
 * @param {Map<string, string>} arg2_rename_map
 * @param {Set<string>} arg3_cap_keys
 * @param {number} arg4_baseline_count
 *
 * @returns {Object}
 */
function commitShardMutationsAndMirror (arg0_cfg, arg1_delete_keys, arg2_rename_map, arg3_cap_keys, arg4_baseline_count) {
  //Convert from parameters
  let baseline_count = arg4_baseline_count;
  let cap_keys = arg3_cap_keys;
  let cfg = arg0_cfg;
  let delete_keys = arg1_delete_keys;
  let rename_map = arg2_rename_map;

  //Declare local instance variables
  let dv_dir = path.resolve(cfg.paths.dv_dir);
  let guard = new global.JevRegressionGuard({
    baseline_count: baseline_count,
    cumulative_deleted: 0,
    log_path: path.resolve(cfg.paths.ledger_dir, "entity_audit_regression_log.jsonl"),
    max_deletion_ratio: 0.01
  });
  let trans_dir = path.resolve(cfg.paths.transform_dir);
  let visu_dir = path.resolve(cfg.paths.visu_dir);

  //Guard clauses: strict pre-commit 1,00% deletion cap & zero capital deletions
  for (let dk of delete_keys) {
    if (cap_keys.has(dk)) {
      throw new Error(`[JevEntityAudit] BLOCKED: Attempted to delete protected capital key "${dk}".`);
    }
  }
  guard.validateBatchPreCommit({
    batch_deletions: delete_keys.size,
    erroneous_merges: [],
    stage: "entity_and_name_audit_preflight"
  });

  //Function body
  let { manifest: cur_man, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
  let stats = {
    deleted_actual: 0,
    others_cleaned: 0,
    renamed_actual: 0,
    shards_modified: 0,
    total_remaining: 0
  };
  let shard_counts = new Map();
  let shard_bytes = new Map();

  for (let s = 0; s < shard_files.length; s++) {
    let sf = shard_files[s];
    let src_path = path.join(visu_dir, sf.fn);
    let obj = JSON.parse(fs.readFileSync(src_path, "utf8"));
    let keys = Object.keys(obj);
    let shard_dirty = false;

    for (let i = 0; i < keys.length; i++) {
      let ck = keys[i];
      if (delete_keys.has(ck)) {
        delete obj[ck];
        stats.deleted_actual++;
        shard_dirty = true;
        continue;
      }
      let c = obj[ck];
      if (!c || typeof c !== "object") continue;

      if (rename_map.has(ck)) {
        let new_name = rename_map.get(ck);
        if (new_name && c.name !== new_name) {
          c.name = new_name;
          stats.renamed_actual++;
          shard_dirty = true;
        }
      }

      //Strip debug tokens and " NO MORE" suffixes from other_names & original_names
      if (Array.isArray(c.other_names) && c.other_names.length > 0) {
        let cleaned = [];
        let seen = new Set();
        let o_changed = false;
        for (let x = 0; x < c.other_names.length; x++) {
          let orig = String(c.other_names[x] || "").trim();
          let stripped = orig.replace(/\s+NO[_\s]MORE\b/gi, "").trim();
          if (!stripped || isDebugOrNullName(stripped)) {
            o_changed = true;
            continue;
          }
          if (stripped !== orig) o_changed = true;
          let low = stripped.toLowerCase();
          if (!seen.has(low)) {
            seen.add(low);
            cleaned.push(stripped);
          } else {
            o_changed = true;
          }
        }
        if (o_changed) {
          c.other_names = cleaned;
          stats.others_cleaned++;
          shard_dirty = true;
        }
      }
    }

    let rem_keys = Object.keys(obj);
    shard_counts.set(sf.fn, rem_keys.length);
    stats.total_remaining += rem_keys.length;

    if (shard_dirty) {
      let entries = Object.entries(obj);
      obj = null;
      let vis_out = path.join(visu_dir, sf.fn);
      StadesterShardStreamUtils.streamWriteSingleShardAtomic(vis_out, entries);
      StadesterShardStreamUtils.atomicCopyFileSync(vis_out, path.join(trans_dir, sf.fn));
      StadesterShardStreamUtils.atomicCopyFileSync(vis_out, path.join(dv_dir, sf.fn));
      shard_bytes.set(sf.fn, fs.statSync(vis_out).size);
      stats.shards_modified++;
      entries = null;
    } else {
      shard_bytes.set(sf.fn, fs.statSync(src_path).size);
      obj = null;
    }
    if (typeof global.gc === "function") global.gc();
  }

  //Verify final deletion count against hard 1,00% cap
  guard.validateBatchPreCommit({
    batch_deletions: stats.deleted_actual,
    erroneous_merges: [],
    stage: "entity_and_name_audit_postcheck"
  });

  //Update stadester_manifest.json identically across all 3 directories (keeping stadester_sources.json untouched!)
  if (cur_man) {
    let now_iso = new Date().toISOString();
    cur_man.generated_at_gmt0 = now_iso;
    cur_man.updated_at_gmt0 = now_iso;
    cur_man.total_entries = stats.total_remaining;
    cur_man.total_settlements = stats.total_remaining;
    cur_man.jev_entity_and_name_audit = {
      applied_at_gmt0: now_iso,
      baseline_before_audit: baseline_count,
      deleted_non_discrete: stats.deleted_actual,
      deletion_pct: Number(((stats.deleted_actual / baseline_count) * 100).toFixed(4)),
      others_cleaned: stats.others_cleaned,
      renamed_debug_or_glitch: stats.renamed_actual
    };
    if (Array.isArray(cur_man.regions)) {
      for (let i = 0; i < cur_man.regions.length; i++) {
        let reg = cur_man.regions[i];
        let r_cnt = 0;
        let r_bytes = 0;
        let r_files = Array.isArray(reg.files) ? reg.files : [];
        for (let x = 0; x < r_files.length; x++) {
          let fn = r_files[x];
          if (shard_counts.has(fn)) r_cnt += shard_counts.get(fn);
          if (shard_bytes.has(fn)) r_bytes += shard_bytes.get(fn);
        }
        reg.count = r_cnt;
        if (reg.bytes !== undefined) reg.bytes = r_bytes;
      }
    }
    let man_str = JSON.stringify(cur_man, null, 2);
    StadesterShardStreamUtils.atomicWriteSync(path.join(visu_dir, "stadester_manifest.json"), man_str);
    StadesterShardStreamUtils.atomicWriteSync(path.join(trans_dir, "stadester_manifest.json"), man_str);
    StadesterShardStreamUtils.atomicWriteSync(path.join(dv_dir, "stadester_manifest.json"), man_str);
  }

  //Sync BOTH partitioned city_metadata/ and monolithic city_metadata.json
  let meta_stats = syncAllCityMetadata(dv_dir, delete_keys, rename_map, cap_keys);

  //Return statement
  return {
    meta_stats: meta_stats,
    shard_stats: stats
  };
}


/**
 * Main entrypoint supporting `--smoke-test`, `--plan`, `--classify`, and `--apply`.
 */
async function main () {
  let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  let opts = parseArgs(process.argv.slice(2));
  let audit_dir = path.resolve(cfg.paths.ledger_dir, "entity_name_audit");
  fs.mkdirSync(audit_dir, { recursive: true });

  let client = new global.JevApiClient({
    budget_cap_usd: cfg.budget.hard_cap_usd,
    chars_per_token_estimate: cfg.budget.chars_per_token_estimate,
    endpoint: cfg.api.endpoint,
    ledger_path: path.resolve(cfg.paths.ledger_dir, "budget_ledger.json"),
    max_input_tokens_per_sec: cfg.rate_limits.max_input_tokens_per_second,
    max_retries: cfg.api.max_retries,
    max_rps: cfg.rate_limits.max_requests_per_second,
    mock: opts.mock,
    model: cfg.api.model,
    price_per_million_input_tokens: cfg.budget.price_per_million_input_tokens_usd,
    request_timeout_ms: cfg.api.request_timeout_ms,
    soft_stop_usd: cfg.budget.soft_stop_usd,
    tranche_checkpoint_usd: cfg.budget.tranche_checkpoint_usd
  });

  if (opts.smoke_test) {
    let smoke = await client.runSmokeTest();
    console.log("[JevEntityAudit] Smoke test:", JSON.stringify(smoke));
    return;
  }

  let cap_keys = loadProtectedCapitalKeys(cfg.paths.dv_meta_dir);
  let plan_path = path.join(audit_dir, "candidate_plan.json");
  let plan = null;

  if (opts.plan || !fs.existsSync(plan_path)) {
    console.log(`[JevEntityAudit] Scanning all 58 shards (protected capitals=${cap_keys.size})...`);
    plan = scanCandidatesStreaming(cfg.paths.visu_dir, cap_keys);
    fs.writeFileSync(plan_path, JSON.stringify({
      entity_pool: plan.entity_pool,
      generated_at_gmt0: new Date().toISOString(),
      name_pool: plan.name_pool,
      protected_capitals: cap_keys.size,
      total_settlements: plan.total_settlements
    }, null, 2), "utf8");
    console.log(`[JevEntityAudit] Plan saved: total=${plan.total_settlements}, name_pool=${plan.name_pool.length}, entity_pool=${plan.entity_pool.length}, 1%_cap=${Math.floor(plan.total_settlements * 0.01)}.`);
  } else {
    plan = JSON.parse(fs.readFileSync(plan_path, "utf8"));
    console.log(`[JevEntityAudit] Loaded cached plan: total=${plan.total_settlements}, name_pool=${plan.name_pool.length}, entity_pool=${plan.entity_pool.length}.`);
  }

  if (!opts.classify && !opts.apply) return;

  //Stage 2: Live Jev classification (checkpointed & idempotent)
  let name_batches = buildNameRepairBatches(plan.name_pool, 15);
  let entity_batches = buildEntityClassificationBatches(plan.entity_pool, 15);
  console.log(`[JevEntityAudit] Running live Jev classification: name_batches=${name_batches.length}, entity_batches=${entity_batches.length}, concurrency=${opts.concurrency}...`);

  let name_results = await executeBatchesParallel(
    client, name_batches, opts.concurrency, path.join(audit_dir, "ckpt_name_repairs.jsonl")
  );
  let entity_results = await executeBatchesParallel(
    client, entity_batches, opts.concurrency, path.join(audit_dir, "ckpt_entity_class.jsonl")
  );

  //Aggregate verified decisions
  let delete_map = new Map();
  let rename_map = new Map();
  let rename_log = [];
  let kept_entity_sample = [];
  let kept_name_sample = [];

  //2a. Process Pass 2 (Name repairs)
  for (let b = 0; b < name_batches.length; b++) {
    let items = name_batches[b].items;
    let ans = extractAnswers(name_results[b].resp);
    for (let x = 0; x < items.length; x++) {
      let item = items[x];
      let nid = `n${x}`;
      let act_obj = ans[`act_${nid}`] || {};
      let conf_obj = ans[`conf_${nid}`] || {};
      let act = String(act_obj.choice || "keep_current");
      let conf = Number(conf_obj.noul !== undefined ? conf_obj.noul : (conf_obj.probability !== undefined ? conf_obj.probability : (act_obj.confidence || 0)));

      if (act === "delete_unrecoverable" && conf >= 0.80 && !item.is_cap && !cap_keys.has(item.key)) {
        delete_map.set(item.key, {
          cats: ["unrecoverable_debug_name"],
          conf: Number(conf.toFixed(4)),
          country: item.country,
          key: item.key,
          max_pop: item.max_pop,
          name: item.name,
          shard: item.shard,
          source_pass: "name_repair"
        });
      } else if (act === "use_proposed" && item.proposed && conf >= 0.70 && !isDebugOrNullName(item.proposed)) {
        rename_map.set(item.key, item.proposed);
        rename_log.push({
          conf: Number(conf.toFixed(4)),
          country: item.country,
          from: item.name,
          key: item.key,
          rule: item.rule,
          shard: item.shard,
          to: item.proposed
        });
      } else if (act.startsWith("use_alt_") && conf >= 0.70) {
        let a_idx = Number(act.slice(8));
        let chosen = (Array.isArray(item.alt_pool) && item.alt_pool[a_idx]) ? item.alt_pool[a_idx] : null;
        if (chosen && !isDebugOrNullName(chosen)) {
          rename_map.set(item.key, chosen);
          rename_log.push({
            conf: Number(conf.toFixed(4)),
            country: item.country,
            from: item.name,
            key: item.key,
            rule: "jev_selected_alt",
            shard: item.shard,
            to: chosen
          });
        }
      } else {
        //Hard fallback ONLY for strict No_more debug placeholders with clean Latin other_names so NONE ever survive
        if (/^no[_\s]more$/i.test(item.name) && item.rule === "promote_latin_other_name" && item.proposed && !isDebugOrNullName(item.proposed)) {
          rename_map.set(item.key, item.proposed);
          rename_log.push({
            conf: Number(conf.toFixed(4)),
            country: item.country,
            from: item.name,
            key: item.key,
            rule: "deterministic_no_more_fallback",
            shard: item.shard,
            to: item.proposed
          });
        } else if (kept_name_sample.length < 40) {
          kept_name_sample.push({ act: act, conf: Number(conf.toFixed(3)), country: item.country, key: item.key, name: item.name, proposed: item.proposed });
        }
      }
    }
  }

  //2b. Process Pass 1 (Entity removals)
  for (let b = 0; b < entity_batches.length; b++) {
    let items = entity_batches[b].items;
    let ans = extractAnswers(entity_results[b].resp);
    for (let x = 0; x < items.length; x++) {
      let item = items[x];
      let cid = `e${x}`;
      let cls_obj = ans[`cls_${cid}`] || {};
      let prob_obj = ans[`del_prob_${cid}`] || {};
      let cls = String(cls_obj.choice || "ambiguous_keep");
      let prob = Number(prob_obj.noul !== undefined ? prob_obj.noul : (prob_obj.probability !== undefined ? prob_obj.probability : 0));

      //Do not delete a record that was successfully repaired to a real settlement name or is a verified discrete settlement
      if (rename_map.has(item.key) || PROTECTED_DISCRETE_SETTLEMENT_KEYS.has(item.key)) continue;

      if (cls === "non_discrete_regional_or_nomadic" && prob >= 0.80 && !item.is_cap && !cap_keys.has(item.key)) {
        delete_map.set(item.key, {
          cats: item.cats,
          conf: Number(prob.toFixed(4)),
          country: item.country,
          key: item.key,
          max_pop: item.max_pop,
          name: item.name,
          pop_span: [item.min_yr, item.max_yr],
          shard: item.shard,
          source_pass: "entity_classification"
        });
      } else if (kept_entity_sample.length < 50) {
        kept_entity_sample.push({ cls: cls, country: item.country, key: item.key, max_pop: item.max_pop, name: item.name, prob: Number(prob.toFixed(3)) });
      }
    }
  }

  //Apply human-audited explicit overrides (verified discrete town protections + missed macro/survey stubs + explicit clean renames)
  for (let pk of PROTECTED_DISCRETE_SETTLEMENT_KEYS) {
    delete_map.delete(pk);
  }
  for (let [rk, rv] of Object.entries(VERIFIED_EXPLICIT_RENAMES)) {
    delete_map.delete(rk);
    rename_map.set(rk, rv);
    rename_log.push({
      conf: 1.0,
      country: "",
      from: rk,
      key: rk,
      rule: "verified_explicit_rename",
      shard: "",
      to: rv
    });
  }
  for (let ov of VERIFIED_STUB_DELETE_OVERRIDES) {
    if (!cap_keys.has(ov.key) && !PROTECTED_DISCRETE_SETTLEMENT_KEYS.has(ov.key)) {
      rename_map.delete(ov.key);
      delete_map.set(ov.key, {
        cats: ov.cats,
        conf: 0.99,
        country: ov.country,
        key: ov.key,
        max_pop: 0,
        name: ov.name,
        shard: "",
        source_pass: "human_verified_stub_override"
      });
    }
  }

  let deletions_list = Array.from(delete_map.values());
  let max_allowed_del = Math.floor(plan.total_settlements * 0.01);
  let del_pct = Number(((deletions_list.length / plan.total_settlements) * 100).toFixed(4));

  let summary = {
    baseline_settlements: plan.total_settlements,
    budget_spent_usd: Number(client.ledger.total_spent_usd.toFixed(6)),
    deletion_budget_1pct: max_allowed_del,
    deletions_pct: del_pct,
    deletions_planned: deletions_list.length,
    entity_candidates_evaluated: plan.entity_pool.length,
    generated_at_gmt0: new Date().toISOString(),
    kept_entity_sample: kept_entity_sample,
    kept_name_sample: kept_name_sample,
    name_candidates_evaluated: plan.name_pool.length,
    renames_planned: rename_log.length,
    within_1pct_budget: deletions_list.length <= max_allowed_del
  };

  fs.writeFileSync(path.join(audit_dir, "deletions_planned.json"), JSON.stringify(deletions_list, null, 2), "utf8");
  fs.writeFileSync(path.join(audit_dir, "renames_planned.json"), JSON.stringify(rename_log, null, 2), "utf8");
  fs.writeFileSync(path.join(audit_dir, "classification_summary.json"), JSON.stringify(summary, null, 2), "utf8");

  console.log("[JevEntityAudit] Classification Summary:", JSON.stringify({
    baseline_settlements: summary.baseline_settlements,
    budget_spent_usd: summary.budget_spent_usd,
    deletion_budget_1pct: summary.deletion_budget_1pct,
    deletions_pct: summary.deletions_pct,
    deletions_planned: summary.deletions_planned,
    renames_planned: summary.renames_planned,
    within_1pct_budget: summary.within_1pct_budget
  }, null, 2));

  if (opts.apply) {
    let delete_keys = new Set(deletions_list.map((d) => d.key));
    console.log(`[JevEntityAudit] Committing ${delete_keys.size} removals and ${rename_map.size} renames across 3-way mirrors + city_metadata...`);
    let commit_res = commitShardMutationsAndMirror(cfg, delete_keys, rename_map, cap_keys, plan.total_settlements);
    fs.writeFileSync(path.join(audit_dir, "commit_report.json"), JSON.stringify({
      commit_res: commit_res,
      committed_at_gmt0: new Date().toISOString(),
      summary: summary
    }, null, 2), "utf8");
    console.log("[JevEntityAudit] COMMIT COMPLETE:", JSON.stringify(commit_res, null, 2));
  }
}

main().catch((err) => {
  console.error("[JevEntityAudit] FATAL:", err && err.message ? err.message : err);
  process.exit(1);
});
