//Targeted Pass A2 residual duplicate sweep using TypeSafe System One (Jev).
//Collects all un-truncated residual duplicate candidates matching `audit_proximity_duplicates.js`
//and `scan_global_toponymy_10000bc_2025ad.js` (`spatial_duplicates`), evaluates them live
//via `pass_a2_checkpoint.jsonl`, supplements within remaining headroom from Pass A1 escalated
//high-confidence pairs (`<= 6200` cumulative Step 3 deletions cap, preserving >= 538 headroom
//below the 1% hard cap), and commits via `commitDuplicateMergesStreaming`.

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

require("./JevApiClient.js");
require("./JevBatchBuilder.js");
require("./JevRegressionGuard.js");
require("./JevTrancheAuditor.js");
let harness = require("./run_jev_harness.js");
let { StadesterShardStreamUtils } = require("../stadester_shard_stream_utils.js");

let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");
let ARCH_WRAPPER_RE = /\b(hinterland|place near|cova |cave |site \d+|shelter|mound group|barrows)\b/i;
let RESERVE_NUM_RE = /\s+\d+[A-Z]?$/;
let QUALIFIER_PREFIX_RE = /^(.{3,}?)(?:\s+(?:an der|am|im|in der|in|bei|ob der|ob|auf der|auf|unter|vor der|vor|sur|en|lès|les|de la|de las|de los|del|de|di|da|dos|das|upon|on the|on|under|by|next|with|cum|nad|pod|pri|u|na|v|ve|za|do|no)\s+.+|-(?:sur|en|lès|les|de|upon|on|under|am|im|an|bei)-.+)$/i;
let DIR_PREFIX_RE = /\b(north|south|east|west|upper|lower|old|new|great|little|big|small|saint|sainte|san|santa|santo|sao|ober|unter|klein|gross|alt|neu|nieder|haute|basse|grand|petit|nuevo|nueva|viejo|vieja|alto|alta|bajo|baja|sur|norte|este|oeste|norr|soder|oster|vaster|vastra|ostra|stora|lilla)\b/i;

let TWIN_CITY_EXEMPT = new Set([
  "basel", "blaine", "bristol", "brownsville", "buffalo", "calais", "calexico",
  "chiasso", "cieszyn", "ciudadjuarez", "comines", "delrio", "detroit", "douglas", "eaglepass",
  "encarnacion", "esc", "espindola", "fortkent", "frankfurt", "goerlitz", "gorizia", "guben", "hidalgo",
  "irun", "kansascity", "kehl", "kinshasa", "kostajnica", "laredo", "laufenburg", "lefkosia", "leticia",
  "lloydminster", "madawaska", "narva", "niagarafalls", "nicosia", "nogales",
  "ogdensburg", "padangbesar", "porthuron", "presidio", "reynosa", "rheinfelden", "rivera", "roma", "ruse",
  "saintlouis", "sanluis", "saultstemarie", "stanstead", "stlouis", "sumas",
  "tecate", "texarkana", "tijuana", "tornio", "ungheni", "valga", "vanburen", "walk"
]);

let COUNTRY_ALIASES = new Map([
  ["austria", "at_cz_grp"],
  ["austria and czechoslovakia", "at_cz_grp"],
  ["congo", "congo_grp"],
  ["democratic republic of the congo", "congo_grp"],
  ["republic of the congo", "congo_grp"],
  ["netherlands", "nl_grp"],
  ["the netherlands", "nl_grp"],
  ["romania", "ro_grp"],
  ["romenia", "ro_grp"],
  ["tanzania", "tanzania_grp"],
  ["united republic of tanzania", "tanzania_grp"],
  ["turkey", "tr_grp"],
  ["turkey-in-europe", "tr_grp"],
  ["uk", "uk_grp"],
  ["united kingdom", "uk_grp"],
  ["china", "china_hk_grp"],
  ["hong kong", "china_hk_grp"],
  ["somalia", "somalia_grp"],
  ["somaliland", "somalia_grp"],
  ["scandinavia", "scandi_grp"],
  ["sweden", "scandi_grp"],
  ["norway", "scandi_grp"],
  ["denmark", "scandi_grp"],
  ["holy land", "holyland_grp"],
  ["israel", "holyland_grp"],
  ["palestine", "holyland_grp"],
  ["northern italy", "italy_grp"],
  ["southern italy", "italy_grp"],
  ["italy", "italy_grp"],
  ["micronesia", "fsm_grp"],
  ["federated states of micronesia", "fsm_grp"],
  ["cape verde", "cv_grp"],
  ["cabo verde", "cv_grp"],
  ["czech republic", "at_cz_grp"],
  ["czechia", "at_cz_grp"]
]);

/**
 * Parses CLI options for Pass A2 residual runner.
 * @param {Array<string>} arg0_argv
 * @returns {Object}
 */
function parseArgs (arg0_argv) {
  let args = Array.isArray(arg0_argv) ? arg0_argv : [];
  let opts = {
    apply: false,
    budget_usd: 98.0,
    concurrency: 16,
    max_cum_deletions: 6200,
    tranche_usd: 10.0
  };
  for (let i = 0; i < args.length; i++) {
    let tok = String(args[i] || "");
    if (tok === "--apply") opts.apply = true;
    else if (tok.startsWith("--concurrency=")) opts.concurrency = Math.min(16, Math.max(1, Number(tok.slice(14)) || 16));
    else if (tok.startsWith("--budget-usd=")) opts.budget_usd = Math.min(200.0, Math.max(0.01, Number(tok.slice(13)) || 98.0));
    else if (tok.startsWith("--tranche-usd=")) opts.tranche_usd = Math.max(0.000001, Number(tok.slice(14)) || 10.0);
    else if (tok.startsWith("--max-cum-deletions=")) opts.max_cum_deletions = Math.min(6738, Math.max(0, Number(tok.slice(20)) || 6200));
  }
  return opts;
}

/**
 * Normalises a stem to lowercase ASCII alphanumeric characters.
 * @param {string} arg0_str
 * @returns {string}
 */
function normStem (arg0_str) {
  return String(arg0_str || "")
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
 * Computes bounded Levenshtein distance capped at 3.
 * @param {string} arg0_a
 * @param {string} arg1_b
 * @returns {number}
 */
function levDist (arg0_a, arg1_b) {
  let m = arg0_a.length, n = arg1_b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    let rmin = cur[0];
    for (let j = 1; j <= n; j++) {
      let cost = arg0_a[i - 1] === arg1_b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rmin) rmin = cur[j];
    }
    if (rmin > 3) return 99;
    let tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[n];
}

/**
 * Discovers un-truncated residual duplicate candidates matching `audit_proximity_duplicates.js`
 * and `scan_global_toponymy_10000bc_2025ad.js` (`spatial_duplicates` at -588 and 1532 <= 10km).
 *
 * @param {Array<Object>} arg0_records
 * @param {Map<string, Object>} arg1_meta_map
 * @param {Set<string>} arg2_cap_set
 * @param {Set<string>} arg3_protected_pairs
 *
 * @returns {Array<Object>}
 */
function collectResidualCandidatePairs (arg0_records, arg1_meta_map, arg2_cap_set, arg3_protected_pairs) {
  let records = arg0_records;
  let meta_map = arg1_meta_map;
  let cap_set = arg2_cap_set;
  let protected_pairs = arg3_protected_pairs;

  let normCountry = function (arg0_c) {
    let lc = String(arg0_c || "").trim().toLowerCase();
    return COUNTRY_ALIASES.get(lc) || lc;
  };

  let pts = [];
  let by_key = new Map();
  let grid = new Map();
  let pts_by_ctry = new Map();
  let parent_grid = new Map();
  let spatial_buckets = new Map();
  let AUDIT_EPOCHS = [];
  for (let y = -10000; y <= 2000; y += 200) AUDIT_EPOCHS.push(y);
  for (let ay of [-588, -500, 100, 500, 750, 1138, 1300, 1500, 1532, 1814, 1950, 2025]) {
    if (!AUDIT_EPOCHS.includes(ay)) AUDIT_EPOCHS.push(ay);
  }
  AUDIT_EPOCHS.sort(function (a, b) { return a - b; });
  let ep_stem_buckets = new Map();

  for (let i = 0; i < records.length; i++) {
    let r = records[i];
    let c = r.city;
    if (!c || !Array.isArray(c.coords) || c.coords.length < 2) continue;
    let lat = Number(c.coords[0]), lon = Number(c.coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (RESERVE_NUM_RE.test(c.name || "") || ARCH_WRAPPER_RE.test(r.key)) continue;

    let yrs = c.active_years || [];
    let minY = yrs.length > 0 ? yrs[0] : 9999;
    let maxY = yrs.length > 0 ? yrs[yrs.length - 1] : -9999;
    let maxP = 0;
    for (let pv of Object.values(c.sample_pops || {})) {
      if (Number(pv) > maxP) maxP = Number(pv);
    }
    let has25 = maxY >= 1950;
    let st = normStem(c.name);
    let mv = meta_map.get(r.key) || null;
    let hns = mv && Array.isArray(mv.historical_names) ? mv.historical_names : [];
    let res_st = hns.length > 0 ? normStem(hns[hns.length - 1].name || c.name) : st;
    if (st.length < 3) continue;

    let item = {
      has25: has25,
      hns: hns,
      idx: pts.length,
      k: r.key,
      kst: normStem(r.key.replace(/(?:\s*\([^)]*\)|_\d+)?-[^-]+$/, "")),
      lat: lat,
      lon: lon,
      maxP: maxP,
      maxY: maxY,
      minY: minY,
      name: c.name || "",
      nc: normCountry(c.country),
      rec: r,
      res_st: res_st,
      st: st
    };
    pts.push(item);
    by_key.set(r.key, item);

    let gk = `${Math.floor(lat * 5)},${Math.floor(lon * 5)}`;
    if (!grid.has(gk)) grid.set(gk, []);
    grid.get(gk).push(item);
    if (item.nc) {
      if (!pts_by_ctry.has(item.nc)) pts_by_ctry.set(item.nc, []);
      pts_by_ctry.get(item.nc).push(item);
    }

    if (item.maxP >= 3000 || cap_set.has(r.key)) {
      let pstems = new Set([st]);
      for (let h of hns) {
        let hs = normStem(h.name);
        if (hs.length >= 3) pstems.add(hs);
      }
      item.is_cap = cap_set.has(r.key);
      item.pstems = pstems;
      let pgx = Math.floor(lat * 4), pgy = Math.floor(lon * 4);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          let pgk = `${pgx + dx},${pgy + dy}`;
          if (!parent_grid.has(pgk)) parent_grid.set(pgk, []);
          parent_grid.get(pgk).push(item);
        }
      }
    }

    for (let ep of [-588, 1532]) {
      if (minY <= ep && maxY >= ep) {
        let dn = global.JevBatchBuilder.resolveToponymAtYear(c, mv, ep);
        let dnorm = normStem(dn);
        if (dnorm.length >= 3) {
          let sbk = `${ep}|${dnorm}`;
          if (!spatial_buckets.has(sbk)) spatial_buckets.set(sbk, []);
          spatial_buckets.get(sbk).push(item);
        }
      }
    }

    if (hns.length === 0) {
      let bk = `${item.nc}|${st}`;
      if (!ep_stem_buckets.has(bk)) ep_stem_buckets.set(bk, []);
      ep_stem_buckets.get(bk).push(item.idx);
    } else {
      let added = new Set();
      for (let ep of AUDIT_EPOCHS) {
        if (ep < minY || ep > maxY) continue;
        let dst = normStem(global.JevBatchBuilder.resolveToponymAtYear(c, mv, ep));
        if (dst.length >= 3 && !added.has(dst)) {
          added.add(dst);
          let bk = `${item.nc}|${dst}`;
          if (!ep_stem_buckets.has(bk)) ep_stem_buckets.set(bk, []);
          ep_stem_buckets.get(bk).push(item.idx);
        }
      }
    }
  }

  let pair_map = new Map();
  let addCand = function (arg0_p, arg1_q, arg2_sig, arg3_pri) {
    if (!arg0_p || !arg1_q || arg0_p.k === arg1_q.k) return;
    if (protected_pairs.has(`${arg0_p.k}|${arg1_q.k}`) || protected_pairs.has(`${arg1_q.k}|${arg0_p.k}`)) return;
    if ((arg0_p.name === "London" && arg1_q.name === "City of London") ||
        (arg1_q.name === "London" && arg0_p.name === "City of London")) return;
    let pair_sig = arg0_p.k < arg1_q.k ? `${arg0_p.k}|${arg1_q.k}` : `${arg1_q.k}|${arg0_p.k}`;
    let dist_km = global.JevBatchBuilder.haversineKm([arg0_p.lat, arg0_p.lon], [arg1_q.lat, arg1_q.lon]);
    let ex = pair_map.get(pair_sig);
    if (!ex || arg3_pri < ex.priority) {
      pair_map.set(pair_sig, {
        a: arg0_p.rec,
        b: arg1_q.rec,
        dist_km: Number(dist_km.toFixed(3)),
        match_signal: arg2_sig,
        pair_sig: pair_sig,
        priority: arg3_pri
      });
    }
  };

  //1. spatial_duplicates (same resolved name <= 10 km at -588 and 1532)
  for (let arr of spatial_buckets.values()) {
    if (arr.length < 2) continue;
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        let d = global.JevBatchBuilder.haversineKm([arr[i].lat, arr[i].lon], [arr[j].lat, arr[j].lon]);
        if (d <= 10.0) addCand(arr[i], arr[j], "spatial_dup_epoch", 1);
      }
    }
  }

  //2. qualifier_dup & suffix2_clone & misgeocoded_clone across country buckets
  for (let carr of pts_by_ctry.values()) {
    if (carr.length < 2) continue;
    let base_idx = new Map();
    let stem_idx = new Map();
    for (let c of carr) {
      if (!base_idx.has(c.st)) base_idx.set(c.st, []);
      base_idx.get(c.st).push(c);
      for (let cs of new Set([c.st, c.kst, c.res_st])) {
        if (cs && cs.length >= 3) {
          if (!stem_idx.has(cs)) stem_idx.set(cs, []);
          stem_idx.get(cs).push(c);
        }
      }
    }

    for (let q of carr) {
      let m = q.name.match(QUALIFIER_PREFIX_RE);
      if (m) {
        let bst = normStem(m[1]);
        if (bst.length >= 3 && !/ancient settlement|archaeological/i.test(q.name)) {
          for (let b of (base_idx.get(bst) || [])) {
            if (b.idx === q.idx || b.maxY < q.minY || q.maxY < b.minY) continue;
            let d = global.JevBatchBuilder.haversineKm([q.lat, q.lon], [b.lat, b.lon]);
            if (d <= 5.0) addCand(b, q, "qualifier_dup", 1);
          }
        }
      }

      if (q.has25 && /(?:_\d+$|\(mod_[a-z0-9_]+\)|\(town\)|\(municip\.?\))/i.test(q.k)) {
        let cands = stem_idx.get(q.kst) || stem_idx.get(q.st) || [];
        for (let can of cands) {
          if (can.idx === q.idx || !can.has25) continue;
          if (q.kst !== can.st && q.st !== can.st) continue;
          let d = global.JevBatchBuilder.haversineKm([q.lat, q.lon], [can.lat, can.lon]);
          let ratio = Math.max(q.maxP, can.maxP) / Math.max(1, Math.min(q.maxP, can.maxP));
          if (d <= 15.0 || (d <= 60.0 && (/_\d+$/.test(q.k) || Math.max(q.maxP, can.maxP) >= 15000) && ratio <= 2.5)) {
            addCand(q, can, "suffix2_clone", 2);
          }
        }
      }

      if (!q.has25 && q.maxP >= 1000 && /\((?:em|bd|france|francia|ww|ind|med|mod)_[a-z0-9_]+\)/i.test(q.k)) {
        for (let can of (stem_idx.get(q.st) || [])) {
          if (can.idx === q.idx || (!can.has25 && can.maxP < q.maxP)) continue;
          let d = global.JevBatchBuilder.haversineKm([q.lat, q.lon], [can.lat, can.lon]);
          if (d <= 500.0) addCand(q, can, "misgeocoded_clone", 1);
        }
      }
    }
  }

  //3. parent_exonym_hijack (<= 20 km)
  for (let r of pts) {
    if (r.hns.length === 0) continue;
    let pgk = `${Math.floor(r.lat * 4)},${Math.floor(r.lon * 4)}`;
    let peers = parent_grid.get(pgk) || [];
    for (let h of r.hns) {
      let hs = normStem(h.name);
      if (hs.length < 3 || hs === r.st) continue;
      for (let pr of peers) {
        if (pr.idx === r.idx || pr.st === r.st) continue;
        if (pr.maxP < r.maxP * 3 && !pr.is_cap) continue;
        if (pr.maxY < r.minY || r.maxY < pr.minY) continue;
        let d = global.JevBatchBuilder.haversineKm([r.lat, r.lon], [pr.lat, pr.lon]);
        if (d <= 20.0 && pr.pstems.has(hs)) {
          addCand(r, pr, "parent_exonym_hijack", 2);
          break;
        }
      }
    }
  }

  //4. exact_close & near_match in local grid (same country or cross-border <= 5km)
  for (let p of pts) {
    let gx = Math.floor(p.lat * 5), gy = Math.floor(p.lon * 5);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let q of (grid.get(`${gx + dx},${gy + dy}`) || [])) {
          if (q.idx <= p.idx) continue;
          if (p.maxY < q.minY - 100 || q.maxY < p.minY - 100) continue;
          let d = global.JevBatchBuilder.haversineKm([p.lat, p.lon], [q.lat, q.lon]);
          if (d > 15.0) continue;
          let same_c = Boolean(p.nc && p.nc === q.nc);
          if (p.res_st === q.res_st && Math.max(p.maxP, q.maxP) >= 10000 && ((same_c && d <= 15.0) || d <= 4.0)) {
            addCand(p, q, "exact_resolved", 2);
          } else if (same_c && p.st === q.st) {
            addCand(p, q, "exact_same_ctry", 2);
          } else if (d <= 5.0 && p.st === q.st) {
            addCand(p, q, "exact_xborder", 3);
          } else if (same_c && d <= 5.0 && Math.max(p.st.length, q.st.length) >= 6 && Math.abs(p.st.length - q.st.length) <= 2) {
            let m1 = p.name.match(DIR_PREFIX_RE);
            let m2 = q.name.match(DIR_PREFIX_RE);
            if (d > 1.5 && ((m1 ? m1[0].toLowerCase() : "") !== (m2 ? m2[0].toLowerCase() : ""))) continue;
            let ld = levDist(p.st, q.st);
            let sim = 1.0 - ld / Math.max(p.st.length, q.st.length);
            if (ld <= 2 && sim >= 0.85) addCand(p, q, "near_match", 3);
          }
        }
      }
    }
  }

  let out = Array.from(pair_map.values());
  out.sort(function (a, b) {
    return a.priority - b.priority || a.dist_km - b.dist_km || a.pair_sig.localeCompare(b.pair_sig);
  });
  return out;
}

/**
 * Formats candidate pairs into Jev proximity batches cleanly using the Pass A question schema.
 * @param {Array<Object>} arg0_pairs
 * @param {number} [arg1_pairs_per_batch=12]
 * @returns {Array<Object>}
 */
function buildTargetedBatches (arg0_pairs, arg1_pairs_per_batch) {
  let pairs_per_batch = Number(arg1_pairs_per_batch || 12);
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
  for (let i = 0; i < arg0_pairs.length; i += pairs_per_batch) {
    let slice = arg0_pairs.slice(i, i + pairs_per_batch);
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
        instructions: `In candidate pair ${pid}, are settlement 'a' and settlement 'b' duplicate records of the SAME historical settlement or municipality (YES for orthographic/prefix/qualifier/script variants like Frankfurt vs Frankfurt am Main, Thonon vs Thonon-les-Bains, Klushino vs Клушино, Nice cross-border duplicate, San Jose Toluca vs Toluca de Lerdo, _2 clones at same place; NO for legitimately distinct nearby towns, distinct twin cities, or City of London vs London)?`
      };
      questions[`act_${pid}`] = {
        type: "choice",
        instructions: `Choose the historically accurate resolution for pair ${pid}.`,
        criteria: {
          merge_keep_a: "Same settlement; retain 'a' as canonical and merge 'b' into 'a'",
          merge_keep_b: "Same settlement; retain 'b' as canonical and merge 'a' into 'b'",
          distinct_keep_both: "Legitimately distinct settlements or twin cities; keep both separate",
          uncertain_escalate: "Ambiguous historical record; keep separate"
        }
      };
      questions[`conf_${pid}`] = {
        type: "score",
        instructions: `Rate historical certainty for pair ${pid} (0=uncertain, 4=certain).`,
        criteria: ["Uncertain", "Low", "Moderate", "High", "Certain"]
      };
      questions[`backfill_${pid}`] = {
        type: "noul",
        instructions: `If pair ${pid} is merged as the same historic settlement, should pre-1975 historical population years from the merged duplicate that predate the survivor be preserved (true) rather than discarded (false)?`
      };
    }

    batches.push({
      batch_id: `dup2_batch_${String(batches.length + 1).padStart(5, "0")}`,
      pairs: slice,
      payload: {
        state: {
          guidance: "Evaluate each residual duplicate pair strictly against historical geography. Merge orthographic, preposition/qualifier, script, and identical-settlement cross-border duplicates cleanly; preserve distinct nearby settlements and twin cities.",
          pairs: state_pairs
        },
        questions: questions
      }
    });
  }
  return batches;
}

async function main () {
  let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  let opts = parseArgs(process.argv.slice(2));
  let ledger_dir = path.resolve(cfg.paths.ledger_dir);
  let changelogs_dir = path.resolve(cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));

  let client = new global.JevApiClient({
    budget_cap_usd: Math.min(cfg.budget.hard_cap_usd, opts.budget_usd),
    chars_per_token_estimate: cfg.budget.chars_per_token_estimate,
    endpoint: cfg.api.endpoint,
    ledger_path: path.join(ledger_dir, "budget_ledger.json"),
    max_input_tokens_per_sec: cfg.rate_limits.max_input_tokens_per_second,
    max_retries: cfg.api.max_retries,
    max_rps: cfg.rate_limits.max_requests_per_second,
    mock: false,
    model: cfg.api.model,
    price_per_million_input_tokens: cfg.budget.price_per_million_input_tokens_usd,
    request_timeout_ms: cfg.api.request_timeout_ms,
    soft_stop_usd: Math.min(cfg.budget.soft_stop_usd, opts.budget_usd),
    tranche_checkpoint_usd: opts.tranche_usd
  });

  let active_tranche = Number(client.ledger.tranche_index || 1);
  let { records } = harness.loadLightweightStadesterIndex(cfg.paths.visu_dir);
  let { meta_map, capitals } = harness.loadCityMetadataAndCapitals(cfg.paths.dv_meta_dir);
  let del_state = harness.loadPersistentDeletionState(ledger_dir, records.length);

  let guard = new global.JevRegressionGuard({
    baseline_count: del_state.n_start,
    cumulative_deleted: del_state.cumulative_deleted,
    log_path: path.join(ledger_dir, "behavioural_regression_log.jsonl"),
    max_deletion_ratio: cfg.constraints.max_deletion_ratio
  });

  let rec_by_key = new Map();
  for (let r of records) rec_by_key.set(r.key, r);
  let cap_key_set = new Set(capitals.map(function (c) { return c.key; }));
  let protected_set = new Set(cfg.protected_pairs || []);

  let cands = collectResidualCandidatePairs(records, meta_map, cap_key_set, protected_set);
  console.log(`[PassA2] Discovered ${cands.length} residual duplicate candidate pairs across post-A1 Stadester (${records.length} settlements, cumDel=${del_state.cumulative_deleted}).`);

  let batches = buildTargetedBatches(cands, 12);
  let ckpt_path = path.join(ledger_dir, "pass_a2_checkpoint.jsonl");
  let prior = new Map();
  if (fs.existsSync(ckpt_path)) {
    for (let ln of fs.readFileSync(ckpt_path, "utf8").split(/\r?\n/)) {
      if (!ln.trim()) continue;
      try { let o = JSON.parse(ln); if (o && o.batch_id) prior.set(o.batch_id, o.resp); } catch (e) {}
    }
  }

  let pending_idx = [];
  let results = new Array(batches.length);
  for (let i = 0; i < batches.length; i++) {
    if (prior.has(batches[i].batch_id)) results[i] = { from_checkpoint: true, resp: prior.get(batches[i].batch_id) };
    else pending_idx.push(i);
  }
  console.log(`[PassA2] Executing ${pending_idx.length} live batches (${batches.length - pending_idx.length} cached)...`);

  let cursor = 0;
  let pending_lines = [];
  let flushCkpt = function () {
    if (pending_lines.length === 0) return;
    fs.appendFileSync(ckpt_path, pending_lines.join(""), "utf8");
    pending_lines = [];
  };
  let tranche_err = null;
  let stop_flag = false;
  async function worker () {
    while (!stop_flag && cursor < pending_idx.length) {
      let bi = pending_idx[cursor++];
      let b = batches[bi];
      try {
        let resp = await client.evaluate(b.payload);
        results[bi] = { from_checkpoint: false, resp: resp };
        pending_lines.push(JSON.stringify({ batch_id: b.batch_id, resp: resp }) + "\n");
        if (pending_lines.length >= 100) flushCkpt();
      } catch (err) {
        if (err && (err.code === "TRANCHE_CHECKPOINT_REACHED" || err.exit_code === 43)) {
          stop_flag = true;
          tranche_err = err;
          return;
        }
        throw err;
      }
    }
  }
  let pool = [];
  for (let i = 0; i < Math.min(opts.concurrency, pending_idx.length); i++) pool.push(worker());
  await Promise.all(pool);
  flushCkpt();
  client.saveLedger();

  //Priority Tier 1: live Pass A2 merges
  let tier1_edges = [];
  let seen_sigs = new Set();
  for (let i = 0; i < batches.length; i++) {
    if (!results[i] || !results[i].resp) continue;
    let b = batches[i];
    let ans = results[i].resp.answers || results[i].resp.results || {};
    for (let p_i = 0; p_i < b.pairs.length; p_i++) {
      let pid = `p${p_i}`;
      let same_p = Number(ans[`same_${pid}`]?.noul ?? ans[`same_${pid}`]?.probability ?? 0);
      let choice = String(ans[`act_${pid}`]?.choice || "distinct_keep_both");
      let act_probs = (ans[`act_${pid}`] && ans[`act_${pid}`].probabilities) || {};
      let distinct_p = Number(act_probs.distinct_keep_both || 0);
      let conf = Number(ans[`conf_${pid}`]?.score ?? 0);
      let backfill_p = Number(ans[`backfill_${pid}`]?.noul ?? ans[`backfill_${pid}`]?.probability ?? 0.5);
      let pair = b.pairs[p_i];
      if (
        (choice === "merge_keep_a" || choice === "merge_keep_b") &&
        conf >= 2.0 &&
        distinct_p <= 0.25 &&
        same_p >= 0.65
      ) {
        seen_sigs.add(pair.pair_sig);
        let keep_rec = choice === "merge_keep_a" ? pair.a : pair.b;
        let drop_rec = choice === "merge_keep_a" ? pair.b : pair.a;
        tier1_edges.push({
          allow_earlier_backfill: backfill_p >= 0.5,
          batch_id: b.batch_id,
          choice: choice,
          confidence: conf,
          dist_km: pair.dist_km,
          drop: drop_rec,
          keep: keep_rec,
          same_prob: same_p,
          tier: 1
        });
      }
    }
  }
  tier1_edges.sort(function (a, b) { return b.same_prob - a.same_prob || a.dist_km - b.dist_km; });

  //Priority Tier 2: previously escalated Pass A1 high-confidence pairs (>=0.90 + lexical 0.89)
  let tier2_edges = [];
  let q1_p = path.join(ledger_dir, "pass_a_merges_queue.json");
  if (fs.existsSync(q1_p)) {
    let q1 = JSON.parse(fs.readFileSync(q1_p, "utf8"));
    for (let e of (q1.escalated || [])) {
      if (e.choice !== "merge_keep_a" && e.choice !== "merge_keep_b") continue;
      let ra = rec_by_key.get(e.a);
      let rb = rec_by_key.get(e.b);
      if (!ra || !rb) continue;
      if (ARCH_WRAPPER_RE.test(ra.key) || ARCH_WRAPPER_RE.test(rb.key) || RESERVE_NUM_RE.test(ra.city.name) || RESERVE_NUM_RE.test(rb.city.name)) continue;
      let sig = ra.key < rb.key ? `${ra.key}|${rb.key}` : `${rb.key}|${ra.key}`;
      if (seen_sigs.has(sig) || protected_set.has(`${ra.key}|${rb.key}`) || protected_set.has(`${rb.key}|${ra.key}`)) continue;

      let sa = normStem(ra.city.name), sb = normStem(rb.city.name);
      let is_lex = Boolean(sa && sb && (sa === sb || sa.includes(sb) || sb.includes(sa)));
      if (e.same_prob >= 0.90 || (e.same_prob >= 0.89 && is_lex)) {
        seen_sigs.add(sig);
        let keep_rec = e.choice === "merge_keep_a" ? ra : rb;
        let drop_rec = e.choice === "merge_keep_a" ? rb : ra;
        tier2_edges.push({
          allow_earlier_backfill: true,
          batch_id: "pass_a1_esc_tier2",
          choice: e.choice,
          confidence: 3,
          dist_km: e.dist_km,
          drop: drop_rec,
          keep: keep_rec,
          same_prob: e.same_prob,
          tier: 2
        });
      }
    }
  }
  tier2_edges.sort(function (a, b) { return b.same_prob - a.same_prob || a.dist_km - b.dist_km; });

  let headroom = Math.max(0, opts.max_cum_deletions - del_state.cumulative_deleted);
  let ordered = tier1_edges.concat(tier2_edges);
  let accepted_edges = [];
  for (let ed of ordered) {
    accepted_edges.push(ed);
    if (accepted_edges.length >= headroom) {
      let test_uf = harness.resolveUnionFindMergePlan(accepted_edges, rec_by_key, cap_key_set);
      if (test_uf.drop_count > headroom) {
        accepted_edges.pop();
        break;
      }
    }
  }
  let uf_plan = harness.resolveUnionFindMergePlan(accepted_edges, rec_by_key, cap_key_set);
  //Ensure strict compliance with headroom even after transitive chain contraction
  for (; uf_plan.drop_count > headroom && accepted_edges.length > 0;) {
    accepted_edges.pop();
    uf_plan = harness.resolveUnionFindMergePlan(accepted_edges, rec_by_key, cap_key_set);
  }

  let planned_merges = uf_plan.resolved_merges;
  fs.writeFileSync(path.join(ledger_dir, "pass_a2_merges_queue.json"), JSON.stringify({
    headroom_slots: headroom,
    merges: planned_merges.map(function (m) {
      return {
        allow_earlier_backfill: m.allow_earlier_backfill,
        dist_km: m.dist_km,
        drop: m.drop.key,
        keep: m.keep.key,
        same_prob: m.same_prob
      };
    }),
    planned_count: planned_merges.length,
    spent_usd: Number(client.ledger.total_spent_usd.toFixed(6)),
    tier1_matched: tier1_edges.length,
    tier2_matched: tier2_edges.length
  }, null, 2), "utf8");

  console.log(`[PassA2] Tier1=${tier1_edges.length}, Tier2=${tier2_edges.length}, UF planned_merges=${planned_merges.length}/${headroom} (projected cumDel=${del_state.cumulative_deleted + planned_merges.length}/6738), spent=$${Number(client.ledger.total_spent_usd).toFixed(4)}.`);

  if (opts.apply && planned_merges.length > 0 && !tranche_err) {
    let remaps_p = path.join(ledger_dir, "pass_a_key_remaps.json");
    let prev_remaps = fs.existsSync(remaps_p) ? JSON.parse(fs.readFileSync(remaps_p, "utf8")) : {};
    let combined_remaps = Object.assign({}, prev_remaps, uf_plan.key_remaps);
    harness.commitDuplicateMergesStreaming(planned_merges, cfg, guard, del_state.ledger_file, combined_remaps, cap_key_set);
    StadesterShardStreamUtils.atomicWriteSync(remaps_p, JSON.stringify(combined_remaps, null, 2));

    let cl_rows = [];
    for (let m of planned_merges) {
      let span = m.keep.city.pop_span || [];
      cl_rows.push({
        action: "merge_planned",
        after_name: m.keep.city.name,
        allow_earlier_backfill: m.allow_earlier_backfill,
        batch_id: m.batch_id,
        before_name: m.drop.city.name,
        before_pop_sample: m.keep.city.sample_pops || {},
        benchmark_year: span.length >= 2 ? Number(span[span.length - 1]) : 1950,
        confidence: m.confidence,
        coords: m.keep.city.coords,
        country: m.keep.city.country,
        key: m.keep.key,
        partner_coords: m.drop.city.coords,
        partner_key: m.drop.key,
        pass: "pass_a2_residual",
        prob: m.same_prob,
        shard: m.keep.shard
      });
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);
  }

  if (tranche_err) throw tranche_err;
}

if (require.main === module) {
  main().catch(function (err) {
    let exit_code = (err && err.exit_code) ? err.exit_code : 1;
    console.error("[PassA2] Error:", err && err.message ? err.message : err);
    process.exit(exit_code);
  });
}
