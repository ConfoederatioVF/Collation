//Applies verified Pass C capital-city status & historical transition timeline patches from
//`tests/jev_harness/pass_c_patches.json` to `state_capitals.json` and `city_metadata/00_capitals.json`,
//following the Pass-3 reconciliation pattern from `apply_phase2_structural_and_capitals.js`.

let crypto = require("crypto");
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

require("./JevTrancheAuditor.js");
let { StadesterShardStreamUtils } = require("../stadester_shard_stream_utils.js");
let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");

/**
 * Parses a dotted historical date (`-3499.1.1`, `1949.10.1`) to fractional year.
 * @param {string} arg0_date
 * @returns {number}
 */
function parseDateFrac (arg0_date) {
  let s = String(arg0_date || "").trim();
  let is_neg = s.startsWith("-");
  let body = is_neg ? s.slice(1) : s;
  let parts = body.split(".");
  let yr = (parseInt(parts[0], 10) || 0) * (is_neg ? -1 : 1);
  let mo = parseInt(parts[1] || "1", 10) || 1;
  let dy = parseInt(parts[2] || "1", 10) || 1;
  return yr + (mo - 1) / 12.0 + (dy - 1) / 366.0;
}

/**
 * Applies verified capital timeline patches cleanly across `state_capitals.json` & `00_capitals.json`.
 * Supports `--dry-run` (default) and `--apply`.
 */
function applyCapitalPatches (arg0_options) {
  let options = (arg0_options) ? arg0_options : {};
  let apply_mode = Boolean(options.apply);
  let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  let ledger_dir = path.resolve(options.ledger_dir || cfg.paths.ledger_dir);
  let patch_path = path.resolve(options.patch_path || path.join(ledger_dir, "pass_c_patches.json"));
  let dv_meta_dir = path.resolve(options.dv_meta_dir || cfg.paths.dv_meta_dir);
  let dv_root = path.dirname(path.dirname(dv_meta_dir));
  let state_cap_path = path.resolve(options.state_cap_path || path.join(dv_root, "state_capitals.json"));
  let meta_cap_path = path.resolve(options.meta_cap_path || path.join(dv_meta_dir, "00_capitals.json"));
  let visu_dir = path.resolve(options.visu_dir || cfg.paths.visu_dir);

  if (!fs.existsSync(patch_path)) {
    throw new Error(`[ApplyJevCapitals] Missing patch file: ${patch_path}`);
  }

  let patch = JSON.parse(fs.readFileSync(patch_path, "utf8"));
  let remove_keys = new Set(Array.isArray(patch.remove_false_capitals) ? patch.remove_false_capitals : []);
  let span_updates = Array.isArray(patch.state_timeline_updates) ? patch.state_timeline_updates : [];
  let key_remaps = Array.isArray(patch.key_remaps) ? patch.key_remaps : [];
  let remove_timeline_entries = Array.isArray(patch.remove_timeline_entries) ? patch.remove_timeline_entries : [];
  let add_timeline_entries = Array.isArray(patch.add_timeline_entries) ? patch.add_timeline_entries : [];

  //Stream shard metadata keys read-only (~100 MB) to ensure all referenced keys exist in stadester_2.0
  let { shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
  let cur_cities_meta = new Map();
  for (let sf of shard_files) {
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    for (let [ck, c] of Object.entries(obj)) {
      if (!c || typeof c !== "object") continue;
      cur_cities_meta.set(ck, {
        coords: Array.isArray(c.coords) ? c.coords : [0, 0],
        country: String(c.country || ""),
        historical_names: Array.isArray(c.historical_names) ? c.historical_names : [],
        name: String(c.name || ""),
        other_names: Array.isArray(c.other_names) ? c.other_names : [],
        region_shard: sf.proj_code
      });
    }
    obj = null;
    if (typeof global.gc === "function") global.gc();
  }

  let sc = JSON.parse(fs.readFileSync(state_cap_path, "utf8"));
  let pass_a_remaps_p = path.join(ledger_dir, "pass_a_key_remaps.json");
  let pass_a_remaps = fs.existsSync(pass_a_remaps_p) ? JSON.parse(fs.readFileSync(pass_a_remaps_p, "utf8")) : {};
  let sc_updated = 0;
  let sc_removed = 0;

  for (let entry of Object.values(sc)) {
    if (!entry || !Array.isArray(entry.timeline)) continue;
    for (let tl of entry.timeline) {
      if (tl && tl.key && pass_a_remaps[tl.key] && cur_cities_meta.has(pass_a_remaps[tl.key])) {
        tl.key = pass_a_remaps[tl.key];
        sc_updated++;
      }
    }
  }

  for (let fx of key_remaps) {
    if (sc[fx.sid] && Array.isArray(sc[fx.sid].timeline) && sc[fx.sid].timeline[fx.idx]) {
      if (fx.new_key && cur_cities_meta.has(fx.new_key) && sc[fx.sid].timeline[fx.idx].key !== fx.new_key) {
        let c_new = cur_cities_meta.get(fx.new_key);
        sc[fx.sid].timeline[fx.idx].key = fx.new_key;
        if (fx.new_city) sc[fx.sid].timeline[fx.idx].city = fx.new_city;
        if (c_new && Array.isArray(c_new.coords) && c_new.coords.length >= 2)
          sc[fx.sid].timeline[fx.idx].coords = [c_new.coords[1], c_new.coords[0]];
        sc_updated++;
      }
    }
  }

  for (let upd of span_updates) {
    if (sc[upd.sid] && Array.isArray(sc[upd.sid].timeline) && sc[upd.sid].timeline[upd.idx]) {
      let tl = sc[upd.sid].timeline[upd.idx];
      if (upd.start) {
        tl.start = upd.start;
        tl.start_frac = parseDateFrac(upd.start);
      }
      if (upd.stop) {
        tl.stop = upd.stop;
        tl.stop_frac = parseDateFrac(upd.stop);
      }
      sc_updated++;
    }
  }

  if (remove_timeline_entries.length > 0) {
    for (let rm of remove_timeline_entries) {
      if (!rm || !sc[rm.sid] || !Array.isArray(sc[rm.sid].timeline)) continue;
      let before_len = sc[rm.sid].timeline.length;
      sc[rm.sid].timeline = sc[rm.sid].timeline.filter(function (tl) {
        if (!tl) return false;
        let same_key = tl.key === rm.key;
        let same_start = rm.start ? String(tl.start).trim() === String(rm.start).trim() : true;
        return !(same_key && same_start);
      });
      sc_removed += (before_len - sc[rm.sid].timeline.length);
    }
  }

  if (add_timeline_entries.length > 0) {
    for (let ad of add_timeline_entries) {
      if (!ad || !ad.entry || !ad.entry.key || !cur_cities_meta.has(ad.entry.key)) continue;
      let sid_k = String(ad.sid);
      if (!sc[sid_k] || !Array.isArray(sc[sid_k].timeline)) continue;
      let c_meta = cur_cities_meta.get(ad.entry.key);
      let ent = Object.assign({
        city: c_meta.name || ad.entry.key,
        coords: [c_meta.coords[1], c_meta.coords[0]],
        start_frac: parseDateFrac(ad.entry.start),
        stop_frac: ad.entry.stop ? parseDateFrac(ad.entry.stop) : 2026
      }, ad.entry);
      if (!Number.isFinite(Number(ent.start_frac))) ent.start_frac = parseDateFrac(ent.start);
      if (!Number.isFinite(Number(ent.stop_frac))) ent.stop_frac = ent.stop ? parseDateFrac(ent.stop) : 2026;
      sc[sid_k].timeline.push(ent);
      sc_updated++;
    }
  }

  if (remove_keys.size > 0) {
    for (let entry of Object.values(sc)) {
      if (!entry || !Array.isArray(entry.timeline)) continue;
      let before_len = entry.timeline.length;
      entry.timeline = entry.timeline.filter(function (tl) { return !tl || !remove_keys.has(tl.key); });
      sc_removed += (before_len - entry.timeline.length);
    }
  }

  //Rebuild canonical cap_dict map per city from reconciled state_capitals.json
  let cap_ivs_by_key = new Map();
  for (let [sid_str, entry] of Object.entries(sc)) {
    if (!entry || entry.acapital || !Array.isArray(entry.timeline)) continue;
    let sid_num = Number(sid_str);
    for (let tl of entry.timeline) {
      if (!tl || !tl.key || !cur_cities_meta.has(tl.key) || !tl.start) continue;
      if (!cap_ivs_by_key.has(tl.key)) cap_ivs_by_key.set(tl.key, []);
      cap_ivs_by_key.get(tl.key).push({
        start: String(tl.start).trim(),
        start_frac: Number.isFinite(Number(tl.start_frac)) ? Number(tl.start_frac) : parseDateFrac(tl.start),
        state_id: sid_num,
        stop: tl.stop ? String(tl.stop).trim() : "2026.1.1",
        stop_frac: Number.isFinite(Number(tl.stop_frac)) ? Number(tl.stop_frac) : (tl.stop ? parseDateFrac(tl.stop) : 2026)
      });
    }
  }

  let meta_caps = JSON.parse(fs.readFileSync(meta_cap_path, "utf8"));
  let meta_by_key = new Map();
  let stripped_bogus = 0;

  for (let m of meta_caps) {
    if (!m || !m.key || !cur_cities_meta.has(m.key)) continue;
    if ((!cap_ivs_by_key.has(m.key) || remove_keys.has(m.key)) && m.capital && Object.keys(m.capital).length > 0) {
      delete m.capital;
      stripped_bogus++;
    }
    if (!meta_by_key.has(m.key)) meta_by_key.set(m.key, m);
  }

  let meta_synced = 0;
  let meta_added = 0;
  for (let [k, ivs] of cap_ivs_by_key) {
    //Sweep line over all interval endpoints so enclosed intervals do not null out still-active enclosing spans
    let ev_map = new Map();
    for (let iv of ivs) {
      let fk1 = Math.round(iv.start_frac * 1e5);
      if (!ev_map.has(fk1)) ev_map.set(fk1, { date: iv.start, frac: iv.start_frac });
      let fk2 = Math.round(iv.stop_frac * 1e5);
      if (!ev_map.has(fk2)) ev_map.set(fk2, { date: iv.stop, frac: iv.stop_frac });
    }
    let sorted_evs = Array.from(ev_map.values()).sort(function (a, b) { return a.frac - b.frac; });
    let cap_dict = {};
    let prev_val = "__UNSET__";

    for (let ev of sorted_evs) {
      let active = [];
      for (let iv of ivs) {
        if (iv.start_frac <= ev.frac + 1e-5 && iv.stop_frac > ev.frac + 1e-5) active.push(iv);
      }
      let next_val = null;
      if (active.length > 0) {
        active.sort(function (a, b) {
          if (Math.abs(b.start_frac - a.start_frac) > 1e-5) return b.start_frac - a.start_frac;
          if (Math.abs(b.stop_frac - a.stop_frac) > 1e-5) return b.stop_frac - a.stop_frac;
          return a.state_id - b.state_id;
        });
        next_val = active[0].state_id;
      }
      if (next_val !== prev_val) {
        if (!(next_val === null && ev.frac >= 2026 - 1e-5)) {
          cap_dict[ev.date] = next_val;
          prev_val = next_val;
        }
      }
    }

    let c_info = cur_cities_meta.get(k);
    if (meta_by_key.has(k)) {
      let ex = meta_by_key.get(k);
      ex.capital = cap_dict;
      ex.coords = [c_info.coords[1], c_info.coords[0]];
      ex.country = c_info.country;
      ex.region_shard = c_info.region_shard;
      if (!ex.name) ex.name = c_info.name;
      meta_synced++;
    } else {
      meta_by_key.set(k, {
        capital: cap_dict,
        coords: [c_info.coords[1], c_info.coords[0]],
        country: c_info.country,
        historical_names: c_info.historical_names || [],
        key: k,
        name: c_info.name,
        other_names: c_info.other_names || [],
        region_shard: c_info.region_shard
      });
      meta_added++;
    }
  }

  let stats = {
    apply_mode: apply_mode,
    meta_added: meta_added,
    meta_synced: meta_synced,
    sc_removed: sc_removed,
    sc_updated: sc_updated,
    stripped_bogus: stripped_bogus
  };

  if (apply_mode) {
    StadesterShardStreamUtils.atomicWriteSync(state_cap_path, JSON.stringify(sc, null, 2));
    let cap_str = JSON.stringify(Array.from(meta_by_key.values()), null, 2);
    StadesterShardStreamUtils.atomicWriteSync(meta_cap_path, cap_str);

    let man_path = path.join(dv_meta_dir, "city_metadata_manifest.json");
    if (fs.existsSync(man_path)) {
      let man = JSON.parse(fs.readFileSync(man_path, "utf8"));
      let sum_all = 0;
      if (Array.isArray(man.shards)) {
        for (let s of man.shards) {
          if (s.file === "00_capitals.json") {
            s.count = meta_by_key.size;
            s.sha256 = crypto.createHash("sha256").update(cap_str).digest("hex");
          }
          sum_all += Number(s.count || 0);
        }
      }
      let now_iso = new Date().toISOString();
      man.generated_at_gmt0 = now_iso;
      man.updated_at_gmt0 = now_iso;
      man.total_entries = sum_all;
      man.total_records = sum_all;
      StadesterShardStreamUtils.atomicWriteSync(man_path, JSON.stringify(man, null, 2));
    }

    let budget_p = path.join(ledger_dir, "budget_ledger.json");
    let active_tranche = fs.existsSync(budget_p) ? Number(JSON.parse(fs.readFileSync(budget_p, "utf8")).tranche_index || 1) : 1;
    let changelogs_dir = path.resolve(cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));
    let cap_rows = [];
    for (let rk of remove_keys) {
      let info = cur_cities_meta.get(rk) || {};
      cap_rows.push({
        action: "remove_false_capital",
        after_capital: false,
        after_name: info.name || rk,
        before_capital: true,
        before_name: info.name || rk,
        benchmark_year: 1950,
        coords: info.coords || [],
        country: info.country || "",
        key: rk,
        pass: "pass_c_capitals",
        shard: info.region_shard || "GLOBAL"
      });
    }
    for (let upd of span_updates) {
      let tl = sc[upd.sid] && sc[upd.sid].timeline && sc[upd.sid].timeline[upd.idx];
      let k = tl ? tl.key : (upd.key || "");
      let info = cur_cities_meta.get(k) || {};
      if (k) {
        cap_rows.push({
          action: "capital_updated",
          after_capital: true,
          after_name: info.name || k,
          before_capital: true,
          before_name: info.name || k,
          benchmark_year: tl && tl.start ? parseInt(String(tl.start).split(".")[0], 10) || 1950 : 1950,
          coords: info.coords || [],
          country: info.country || "",
          key: k,
          pass: "pass_c_capitals",
          shard: info.region_shard || "GLOBAL"
        });
      }
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cap_rows);
  }

  console.log(`[ApplyJevCapitals] Done: ${JSON.stringify(stats)}`);
  return stats;
}

if (require.main === module) {
  let apply_flag = process.argv.includes("--apply");
  applyCapitalPatches({ apply: apply_flag });
}

module.exports = { applyCapitalPatches };
