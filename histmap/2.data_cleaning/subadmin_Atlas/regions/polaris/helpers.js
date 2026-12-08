//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");

//Initialise constants
let ASCII_LET_RE = /[A-Za-z]/;
let CYR_RE = /[\u0400-\u04FF]/;
let POLARIS_SHARED = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared");
let GIS_CACHE = path.join(POLARIS_SHARED, "gis");
let GMB_DIR = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/gis_cache/global_municipal_boundaries");
let HIST_LAYERS = path.join(GIS_CACHE, "historical_layers");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/regions/polaris_metadata.json5");
let NATIVE_LOOKUP_PATH = path.join(lib.SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/cache/polaris_native_lookup.json");
let SUBADMIN_DIR = path.join(POLARIS_SHARED, "subadmin");
let OHM_PATH = path.join(SUBADMIN_DIR, "ohm_cache/ohm_polaris_012.geojson");
let PLATES_DIR = path.join(SUBADMIN_DIR, "georef");

//Initialise class
/**
 * Read-only proxy over `DefactoIndex` excluding transient occupations and concessions.
 * @alias polaris.helpers.DefactoFilterProxy
 */
class DefactoFilterProxy {
  constructor (arg0_base, arg1_exclude_ids) {
    this._base = arg0_base;
    this._excl = new Set(Array.from(arg1_exclude_ids || [], function (x) { return parseInt(x, 10); }));
  }

  getPolityInfo (arg0_sid) {
    //Return statement
    return this._base.getPolityInfo(arg0_sid);
  }

  queryActiveCandidates (arg0_geom, arg1_ts, arg2_buf_deg) {
    //Return statement
    return this._base.queryActiveCandidates(arg0_geom, arg1_ts, arg2_buf_deg !== undefined ? arg2_buf_deg : 0.0);
  }

  async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou) {
    let iou = (arg2_iou !== undefined) ? arg2_iou : 0.90;
    //Return statement
    return this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, iou);
  }

  async matchPolity (arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_state_ids) {
    let comb = new Set(this._excl);
    if (arg4_exclude_state_ids) {
      for (let x of arg4_exclude_state_ids) comb.add(parseInt(x, 10));
    }
    //Return statement
    return this._base.matchPolity(arg0_geom, arg1_ts, Boolean(arg2_is_island), Boolean(arg3_allow_remote), comb);
  }

  async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
    let comb = new Set(this._excl);
    if (arg5_exclude_state_ids) {
      for (let x of arg5_exclude_state_ids) comb.add(parseInt(x, 10));
    }
    //Return statement
    return this._base.expandSovereigntyTransitions(
      arg0_geom,
      arg1_t_start,
      arg2_t_end,
      Boolean(arg3_is_island),
      Boolean(arg4_allow_remote),
      comb
    );
  }
}

//Initialise functions
{
  /**
   * Builds a Flatbush spatial index over polygonal GeoJSON objects.
   * @alias polaris.helpers.buildGeomTree
   */
  let buildGeomTree = function (arg0_geoms) {
    let valid_boxes = [];
    let geoms = arg0_geoms || [];
    for (let i = 0; i < geoms.length; i++) {
      let b = lib.GeosFramework.bounds(geoms[i]);
      valid_boxes.push(b || [0, 0, 0, 0]);
    }
    //Return statement
    return lib.GeosFramework.buildSpatialIndex(valid_boxes);
  };

  /**
   * Returns repaired difference `arg0_a \ arg1_b` (`null` when empty).
   * @alias polaris.helpers.geomDiff
   */
  let geomDiff = async function (arg0_a, arg1_b) {
    if (!arg0_a) return null;
    if (!arg1_b) return arg0_a;
    let d = await lib.GeosFramework.difference(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Returns repaired intersection `arg0_a & arg1_b` (`null` when empty).
   * @alias polaris.helpers.geomIntersect
   */
  let geomIntersect = async function (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return null;
    let d = await lib.GeosFramework.intersection(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Strips directional marks, combining acute stress marks, and extra whitespace.
   * @alias polaris.helpers.cleanText
   */
  let cleanText = function (arg0_s) {
    let s = String(arg0_s || "");
    s = s.split("\u200e").join("").split("\u200f").join("").split("\u00a0").join(" ").split("\u0301").join("");
    //Return statement
    return s.replace(/\s+/g, " ").trim();
  };

  /**
   * Transliterates Cyrillic strings cleanly into Latin script using `tables.CYR_TO_LAT`.
   * @alias polaris.helpers.translitCyrToLat
   */
  let translitCyrToLat = function (arg0_text, arg1_tables) {
    let s = cleanText(arg0_text);
    let cyr_map = (arg1_tables && arg1_tables.CYR_TO_LAT) || {};
    let out = [];
    for (let i = 0; i < s.length; i++) {
      let ch = s[i];
      out.push(cyr_map[ch] !== undefined ? cyr_map[ch] : ch);
    }
    //Return statement
    return out.join("").replace(/\s+/g, " ").trim();
  };

  /**
   * Enforces pure English Latin `.name` and zero mixed-script `.endonym`.
   * @alias polaris.helpers.sanitizeNameAndEndonym
   */
  let sanitizeNameAndEndonym = function (arg0_name, arg1_endonym, arg2_tables) {
    let nm = cleanText(arg0_name);
    let endo = cleanText(arg1_endonym);

    if (CYR_RE.test(nm)) nm = translitCyrToLat(nm, arg2_tables);
    nm = nm.split(" & ").join(" and ").split("—").join("-").split("–").join("-");
    nm = nm.replace(/\s+/g, " ").trim();

    if (CYR_RE.test(endo) && ASCII_LET_RE.test(endo)) {
      let homoglyph_fix = {
        A: "А", B: "В", C: "С", E: "Е", H: "Н", I: "І", K: "К",
        M: "М", O: "О", P: "Р", T: "Т", X: "Х", a: "а", c: "с",
        e: "е", i: "і", o: "о", p: "р", x: "х", y: "у"
      };
      let fixed = [];
      for (let i = 0; i < endo.length; i++) fixed.push(homoglyph_fix[endo[i]] || endo[i]);
      endo = fixed.join("");
    }

    endo = endo.split("Коми-Зырян Автономная область").join("Автономная область Коми (Зырян)");
    let cap_pairs = [
      [" Автономная область", " автономная область"],
      [" Автономный округ", " автономный округ"],
      [" Губерния", " губерния"],
      [" Область", " область"],
      [" Край", " край"]
    ];
    for (let i = 0; i < cap_pairs.length; i++) {
      if (endo.includes(cap_pairs[i][0])) endo = endo.split(cap_pairs[i][0]).join(cap_pairs[i][1]);
    }
    //Return statement
    return [nm, endo];
  };

  /**
   * Parses OHM ISO date strings (`1937-09-22`, `1708`, `-0100`) to UF timestamps.
   * @alias polaris.helpers.parseOhmTs
   */
  let parseOhmTs = function (arg0_val, arg1_default_yr, arg2_is_end) {
    let is_end = Boolean(arg2_is_end);
    let s = String(arg0_val || "").trim();
    if (!s) return lib.ts(arg1_default_yr, 1, is_end ? 2 : 1);
    let parsed = lib.uf_time.parseDateStr(s, is_end ? 12 : 1, is_end ? 28 : 1);
    if (!parsed) return lib.ts(arg1_default_yr, 1, is_end ? 2 : 1);
    //Return statement
    return lib.uf_time.dateToTs(parsed[0], parsed[1], parsed[2]);
  };

  /**
   * Splits polygon rings crossing +-180 degrees cleanly into East and West hemispheres.
   * @alias polaris.helpers.repairAntimeridian
   */
  let repairAntimeridian = async function (arg0_geom) {
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;
    let b = lib.GeosFramework.bounds(g);
    if (!b) return null;
    if ((b[2] - b[0]) > 250.0) {
      let parts = (g.type === "MultiPolygon")
        ? g.coordinates.map(function (c) { return { type: "Polygon", coordinates: c }; })
        : [g];
      let kept = [];
      let w_box = lib.GeosFramework.makeBox(-180.0, -90.0, -168.0, 90.0);
      let e_box = lib.GeosFramework.makeBox(168.0, -90.0, 180.0, 90.0);
      for (let i = 0; i < parts.length; i++) {
        let p = parts[i];
        let pb = lib.GeosFramework.bounds(p);
        if (pb && (pb[2] - pb[0]) > 220.0) {
          let wp = await geomIntersect(p, w_box);
          let ep = await geomIntersect(p, e_box);
          if (wp) kept.push(wp);
          if (ep) kept.push(ep);
        } else {
          kept.push(p);
        }
      }
      if (kept.length === 0) return null;
      g = await lib.uGeoms(kept);
    }
    //Return statement
    return g;
  };

  /**
   * Clips a polygon cleanly to `ne_10m` land polygons using Flatbush + fast interior skip.
   * @alias polaris.helpers.clipToLand
   */
  let clipToLand = async function (arg0_geom, arg1_land_tree, arg2_land_geoms, arg3_land_union) {
    let g = await repairAntimeridian(arg0_geom);
    if (!g) return null;
    let gb = lib.GeosFramework.bounds(g);
    if (!gb) return null;
    if (arg3_land_union) {
      try {
        if (await lib.GeosFramework.contains(arg3_land_union, g)) return g;
      } catch (e) {}
    }
    let hit_idxs = arg1_land_tree ? arg1_land_tree.search(gb[0], gb[1], gb[2], gb[3]) : [];
    if (!hit_idxs || hit_idxs.length === 0) return null;
    let hits = [];
    for (let i = 0; i < hit_idxs.length; i++) {
      let lg = arg2_land_geoms[hit_idxs[i]];
      if (lg && (await lib.GeosFramework.intersects(g, lg))) hits.push(lg);
    }
    if (hits.length === 0) return null;
    try {
      let u_hits = await lib.uGeoms(hits);
      if (!u_hits) return null;
      //Return statement
      return await geomIntersect(g, u_hits);
    } catch (e) {
      //Return statement
      return g;
    }
  };

  /**
   * Loads a GeoJSON FeatureCollection's features cleanly.
   * @alias polaris.helpers.loadGeojson
   */
  let loadGeojson = function (arg0_path) {
    if (!fs.existsSync(arg0_path)) return [];
    let data = lib.loadJson(arg0_path);
    //Return statement
    return data.features || [];
  };

  /**
   * Builds crisp `ne_10m` coastline masks, full Sakhalin island, and historical frontier envelopes.
   * @alias polaris.helpers.buildClipMasks
   */
  let buildClipMasks = async function (arg0_defacto) {
    let ne1 = loadGeojson(path.join(GIS_CACHE, "ne_10m_admin_1_ru_ua_by.geojson"));
    let kal_geoms = [];
    let rus_geoms = [];
    let sak_geoms = [];
    let tuva_geoms = [];
    let ukr_blr_geoms = [];

    for (let i = 0; i < ne1.length; i++) {
      let ft = ne1[i];
      let p = ft.properties || {};
      let a3 = p.adm0_a3;
      let iso2 = String(p.iso_3166_2 || "");
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      if (a3 === "RUS") {
        rus_geoms.push(g);
        if (iso2 === "RU-KGD") kal_geoms.push(g);
        else if (iso2 === "RU-TY") tuva_geoms.push(g);
        else if (iso2 === "RU-SAK") sak_geoms.push(g);
      } else if (a3 === "UKR" || a3 === "BLR") {
        ukr_blr_geoms.push(g);
      }
    }

    let all_geoms = rus_geoms.concat(ukr_blr_geoms);
    let rus_land = await lib.uGeoms(rus_geoms);
    let all_land = await lib.uGeoms(all_geoms);
    let kuril_box = lib.GeosFramework.makeBox(145.5, 43.0, 157.0, 51.0);
    let south_sakh_box = lib.GeosFramework.makeBox(140.0, 43.0, 157.0, 50.0);
    let sak_u = sak_geoms.length > 0 ? await lib.uGeoms(sak_geoms) : null;
    let sak_island = sak_u ? await geomIntersect(sak_u, lib.GeosFramework.makeBox(141.0, 45.5, 145.5, 55.0)) : null;

    let pre45_excl_parts = kal_geoms.concat(tuva_geoms).filter(Boolean).concat([kuril_box, south_sakh_box]);
    let pre45_excl = await lib.uGeoms(pre45_excl_parts);
    let all_pre45_geoms = [];
    for (let i = 0; i < all_geoms.length; i++) {
      let gd = await geomDiff(all_geoms[i], pre45_excl);
      if (gd) all_pre45_geoms.push(gd);
    }
    let all_pre45_land = all_land ? await geomDiff(all_land, pre45_excl) : null;

    let view = lib.GeosFramework.makeBox(18.0, 35.0, 180.0, 82.0);
    let polityUnion = async function (arg0_yr, arg1_sids) {
      let ty = lib.ts(arg0_yr, 7, 1);
      let sids_set = new Set(arg1_sids);
      let cands = arg0_defacto.queryActiveCandidates(view, ty, 0.0);
      let parts = [];
      for (let i = 0; i < cands.length; i++) {
        let [iv, poly] = cands[i];
        if (sids_set.has(parseInt(iv.state_id, 10))) parts.push(poly);
      }
      //Return statement
      return parts.length > 0 ? await lib.uGeoms(parts) : null;
    };

    let eastern_rus = rus_geoms.filter(function (g) {
      let b = lib.GeosFramework.bounds(g);
      return b && b[2] > 179.5;
    });
    let chuk_u = await lib.uGeoms(eastern_rus);
    let chuk_clip = await lib.uGeoms([
      lib.GeosFramework.makeBox(178.5, 62.0, 180.0, 72.0),
      lib.GeosFramework.makeBox(-180.0, 62.0, -168.0, 72.0)
    ]);
    let chukotka_180_patch = (chuk_u && chuk_clip) ? await geomIntersect(chuk_u, chuk_clip) : null;

    //Return statement
    return {
      rus_geoms: rus_geoms,
      rus_tree: buildGeomTree(rus_geoms),
      rus_prep: rus_land,
      all_geoms: all_geoms,
      all_tree: buildGeomTree(all_geoms),
      all_prep: all_land,
      pre45_geoms: all_pre45_geoms,
      pre45_tree: buildGeomTree(all_pre45_geoms),
      pre45_prep: all_pre45_land,
      sak_island: sak_island,
      south_sakh_box: south_sakh_box,
      chukotka_180_patch: chukotka_180_patch,
      rus1800_clip: await polityUnion(1800, [5230]),
      rus1700_clip: await polityUnion(1700, [4469, 4796]),
      rus1600_clip: await polityUnion(1600, [4469, 4263, 3758]),
      sibir1500_clip: await polityUnion(1500, [3971, 4080, 4082, 3758, 4207, 3945, 3946, 4003, 3843])
    };
  };

  /**
   * Returns `true` when `atlas_defacto` polity belongs strictly outside POLARIS or is an occupation.
   * @alias polaris.helpers.isExcludedPolityName
   */
  let isExcludedPolityName = function (arg0_pname, arg1_meta) {
    let low = String(arg0_pname || "").toLowerCase();
    let subs = (arg1_meta && arg1_meta.excluded_polity_substrings) || [];
    //Return statement
    return subs.some(function (sub) { return low.includes(sub); });
  };

  /**
   * Maps 1820s/1856/1897 Imperiia governorate spellings to `imperial_adm1_meta` keys using `tables.mapping`.
   * @alias polaris.helpers.canonicalImpKey
   */
  let canonicalImpKey = function (arg0_name, arg1_tables) {
    let low = cleanText(arg0_name).toLowerCase().split("'").join("").split("`").join("");
    let mapping = (arg1_tables && arg1_tables.mapping) || [];
    for (let i = 0; i < mapping.length; i++) {
      let [kws, key] = mapping[i];
      if (kws.some(function (k) { return low.includes(k); })) return key;
    }
    //Return statement
    return null;
  };

  /**
   * Excludes Central Asia (SARAY), Alaska (CENTAUR), Lapmark, and Kingdom-monolith duplicates.
   * @alias polaris.helpers.isNonPolarisImperial
   */
  let isNonPolarisImperial = function (arg0_name) {
    let low = cleanText(arg0_name).toLowerCase();
    let excl = [
      "akmolin", "fergan", "samarkand", "semipalat", "semirech",
      "syr-dar", "turgay", "uralsk", "zakasp", "bukhara", "khiva", "russian america",
      "torneo", "kemi lapmark", "lapland", "kingdom of poland"
    ];
    //Return statement
    return excl.some(function (k) { return low.includes(k); });
  };

  /**
   * Repairs truncated Cyrillic strings in `gb_RUS_ADM2.geojson` and builds English+Cyrillic.
   * @alias polaris.helpers.matchRusAdm2CyrFix
   */
  let matchRusAdm2CyrFix = function (arg0_raw, arg1_fixes, arg2_tables) {
    let s = cleanText(arg0_raw);
    if (arg1_fixes && arg1_fixes[s] !== undefined) s = arg1_fixes[s];
    if (s.endsWith(" муниципальный райо")) s = `${s}н`;
    else if (s.endsWith(" городской окру")) s = `${s}г`;
    else if (s.endsWith(" городской окр")) s = `${s}уг`;
    else if (s.endsWith(" городское поселени")) s = `${s}е`;

    let en = translitCyrToLat(s, arg2_tables);
    if (s.startsWith("ЗАТО ")) {
      en = `ZATO ${translitCyrToLat(s.slice(5).trim(), arg2_tables)}`;
    } else if (s.startsWith("городской округ ")) {
      en = `${translitCyrToLat(s.slice(16).trim(), arg2_tables)} Urban Okrug`;
    } else if (s.startsWith("Муниципальное образование ")) {
      en = `${translitCyrToLat(s.slice(25).trim(), arg2_tables)} Municipality`;
    } else if (s.endsWith(" городской округ")) {
      en = `${translitCyrToLat(s.slice(0, -16).trim(), arg2_tables)} Urban Okrug`;
    } else if (s.endsWith(" городское муниципальное образование")) {
      en = `${translitCyrToLat(s.slice(0, -36).trim(), arg2_tables)} Urban Municipality`;
    } else if (s.endsWith(" муниципальный район")) {
      en = `${translitCyrToLat(s.slice(0, -20).trim(), arg2_tables)} Municipal District`;
    } else if (s.endsWith(" район и город Алексеевка")) {
      en = "Alekseyevsky District and City of Alekseyevka";
    } else if (s.endsWith(" район")) {
      en = `${translitCyrToLat(s.slice(0, -6).trim(), arg2_tables)} District`;
    } else if (s.endsWith(" кожуун")) {
      en = `${translitCyrToLat(s.slice(0, -7).trim(), arg2_tables)} Kozhuun`;
    }
    //Return statement
    return [en, s];
  };

  /**
   * Resolves intervals against `DefactoFilterProxy`, cleans fields, and appends a shard record.
   * @alias polaris.helpers.resolveAndEmit
   */
  let resolveAndEmit = async function (arg0_records, arg1_excluded, arg2_uid, arg3_intervals, arg4_defacto, arg5_meta, arg6_tables, arg7_options) {
    let t_ent0 = Date.now();
    let opts = arg7_options || {};
    let is_isl = Boolean(opts.is_island);
    let allow_rem = Boolean(opts.allow_remote_polity);
    let crk = opts.cross_region_key;
    let excl_self = !Boolean(opts.allow_large_constituent);
    let min_km2 = (opts.min_km2 !== undefined) ? parseFloat(opts.min_km2) : 0.5;

    let cleaned_ivs = [];
    for (let i = 0; i < arg3_intervals.length; i++) {
      let iv = arg3_intervals[i];
      let g = await lib.repairGeom(iv.geom);
      if (!g || (await lib.approxKm2(g)) < min_km2) continue;
      let [nm, endo] = sanitizeNameAndEndonym(iv.name, iv.endonym, arg6_tables);
      if (lib.sc.BAD_NAME_RE.test(nm) || lib.sc.BAD_NAME_RE.test(endo)) continue;
      cleaned_ivs.push(Object.assign({}, iv, { geom: g, name: nm, endonym: endo }));
    }

    if (cleaned_ivs.length === 0) {
      arg1_excluded.push({ entity_uid: arg2_uid, reason: "no_valid_geometry" });
      return;
    }

    let extra_excl = opts.exclude_state_ids;
    let df_use = extra_excl ? new DefactoFilterProxy(arg4_defacto, extra_excl) : arg4_defacto;
    let [events, excl_reason] = await lib.sc.resolveTimelineWithDefacto(cleaned_ivs, df_use, is_isl, allow_rem, excl_self);
    let dt_ent = (Date.now() - t_ent0)/1000;
    if (dt_ent > 1.5) console.log(`  [SLOW] ${arg2_uid}: ${dt_ent.toFixed(2)}s (ivs=${cleaned_ivs.length})`);
    if (excl_reason || !events || events.length === 0) {
      arg1_excluded.push({ entity_uid: arg2_uid, reason: excl_reason || "empty_resolved" });
      return;
    }

    let allow_foreign = Boolean(opts.allow_non_polaris_polity);
    let filtered = [];
    let last_active = false;
    let last_raw_gj = null;
    for (let i = 0; i < events.length; i++) {
      let ev = events[i];
      let g_val = ev.geom;
      if (g_val && typeof g_val === "object") last_raw_gj = g_val;
      if (!g_val) {
        if (last_active) {
          filtered.push(ev);
          last_active = false;
        }
        continue;
      }
      let pinfo = arg4_defacto.getPolityInfo(ev.state_id);
      let pname = (pinfo && pinfo.names) ? pinfo.names.join(" ") : "";
      if (!allow_foreign && isExcludedPolityName(pname, arg5_meta)) {
        if (last_active) {
          filtered.push({ ts: ev.ts, geom: null });
          last_active = false;
        }
        continue;
      }
      if (g_val === "SAME" && !last_active && last_raw_gj) {
        ev = Object.assign({}, ev, { geom: last_raw_gj });
      }
      filtered.push(ev);
      last_active = true;
    }

    if (!filtered.some(function (e) { return Boolean(e.geom); })) {
      arg1_excluded.push({ entity_uid: arg2_uid, reason: "non_polaris_polity" });
      return;
    }

    let min_seg_days = parseInt(opts.min_segment_days || 0, 10) || 0;
    if (min_seg_days > 0 && filtered.length >= 2) {
      let min_mins = min_seg_days*1440;
      let debounced = [];
      for (let i = 0; i < filtered.length; i++) {
        let cur = filtered[i];
        if (cur.geom && i + 1 < filtered.length) {
          let dur = filtered[i + 1].ts - cur.ts;
          if (dur < min_mins && debounced.length > 0 && debounced[debounced.length - 1].geom) continue;
        }
        debounced.push(cur);
      }
      filtered = debounced;
    }

    let final_tl = [];
    let prev_active = null;
    for (let i = 0; i < filtered.length; i++) {
      let ev = filtered[i];
      if (!ev.geom) {
        if (prev_active) {
          final_tl.push(ev);
          prev_active = null;
        }
        continue;
      }
      if (ev.geom === "SAME" && !prev_active) {
        let last_gj = null;
        for (let x = final_tl.length - 1; x >= 0; x--) {
          if (final_tl[x].geom && typeof final_tl[x].geom === "object") {
            last_gj = final_tl[x].geom;
            break;
          }
        }
        if (!last_gj) continue;
        ev = Object.assign({}, ev, { geom: last_gj });
      }
      if (
        prev_active
        && ev.geom === "SAME"
        && prev_active.state_id === ev.state_id
        && prev_active.name === ev.name
        && prev_active.endonym === ev.endonym
        && prev_active.adm_level === ev.adm_level
        && prev_active.source === ev.source
      ) {
        continue;
      }
      final_tl.push(ev);
      prev_active = ev;
    }

    let first_act = final_tl.find(function (e) { return Boolean(e.geom); });
    if (!first_act) {
      arg1_excluded.push({ entity_uid: arg2_uid, reason: "empty_after_dedup" });
      return;
    }
    let rec = {
      entity_uid: arg2_uid,
      region: "POLARIS",
      adm_level: parseInt(first_act.adm_level, 10),
      is_island: is_isl,
      allow_remote_polity: allow_rem,
      timeline: final_tl
    };
    if (crk) rec.cross_region_key = crk;
    arg0_records.push(rec);
  };

  /**
   * Splits `[t0, t1)` across mask interval boundaries and subtracts co-active higher-priority polygons.
   * @alias polaris.helpers.splitAndSubtract
   */
  let splitAndSubtract = async function (arg0_geom, arg1_t0, arg2_t1, arg3_masks) {
    if (!arg0_geom || arg2_t1 <= arg1_t0) return [];
    let pts = new Set([arg1_t0, arg2_t1]);
    let rel_masks = [];
    for (let i = 0; i < arg3_masks.length; i++) {
      let [mt0, mt1, mg] = arg3_masks[i];
      if (!mg || mt1 <= arg1_t0 || mt0 >= arg2_t1) continue;
      if (!(await lib.GeosFramework.intersects(arg0_geom, mg))) continue;
      rel_masks.push([mt0, mt1, mg]);
      if (arg1_t0 < mt0 && mt0 < arg2_t1) pts.add(mt0);
      if (arg1_t0 < mt1 && mt1 < arg2_t1) pts.add(mt1);
    }
    let cuts = Array.from(pts).sort(function (a, b) { return a - b; });
    let out = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      let sa = cuts[i];
      let sb = cuts[i + 1];
      if (sb <= sa) continue;
      let active_m = rel_masks.filter(function (m) { return !(m[1] <= sa || m[0] >= sb); }).map(function (m) { return m[2]; });
      let gs = arg0_geom;
      if (active_m.length > 0) {
        let m_u = await lib.uGeoms(active_m);
        gs = m_u ? await geomDiff(arg0_geom, m_u) : arg0_geom;
      }
      if (gs && (await lib.approxKm2(gs)) >= 25.0) out.push([sa, sb, gs]);
    }
    //Return statement
    return out;
  };

  /**
   * Unions repaired `empire_boundaries_1897_census` polygons matching any name substring.
   * @alias polaris.helpers.union1897
   */
  let union1897 = async function (arg0_feats, arg1_substrs) {
    let parts = [];
    for (let i = 0; i < arg0_feats.length; i++) {
      let ft = arg0_feats[i];
      let nm = String((ft.properties || {}).NAMEENG || "").toLowerCase();
      if (arg1_substrs.some(function (s) { return nm.includes(s); })) {
        let g = await repairAntimeridian(ft.geometry);
        if (g) parts.push(g);
      }
    }
    //Return statement
    return parts.length > 0 ? await lib.uGeoms(parts) : null;
  };

  module.exports = {
    buildClipMasks: buildClipMasks,
    buildGeomTree: buildGeomTree,
    canonicalImpKey: canonicalImpKey,
    cleanText: cleanText,
    clipToLand: clipToLand,
    CYR_RE: CYR_RE,
    DefactoFilterProxy: DefactoFilterProxy,
    geomDiff: geomDiff,
    geomIntersect: geomIntersect,
    GIS_CACHE: GIS_CACHE,
    GMB_DIR: GMB_DIR,
    HIST_LAYERS: HIST_LAYERS,
    isExcludedPolityName: isExcludedPolityName,
    isNonPolarisImperial: isNonPolarisImperial,
    loadGeojson: loadGeojson,
    matchRusAdm2CyrFix: matchRusAdm2CyrFix,
    META_PATH: META_PATH,
    NATIVE_LOOKUP_PATH: NATIVE_LOOKUP_PATH,
    OHM_PATH: OHM_PATH,
    parseOhmTs: parseOhmTs,
    PLATES_DIR: PLATES_DIR,
    POLARIS_SHARED: POLARIS_SHARED,
    repairAntimeridian: repairAntimeridian,
    resolveAndEmit: resolveAndEmit,
    sanitizeNameAndEndonym: sanitizeNameAndEndonym,
    splitAndSubtract: splitAndSubtract,
    SUBADMIN_DIR: SUBADMIN_DIR,
    translitCyrToLat: translitCyrToLat,
    union1897: union1897
  };
}
