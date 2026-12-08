//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");

//Initialise constants
let ALLOWED_POST_WWII_ADMIN_SIDS = new Set([5490, 7168, 7300]);
let CASTLE_CENSUS = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/CASTLE/_shared/censuses/cache");
let CASTLE_SUBADMIN = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/CASTLE/_shared/subadmin");
let GLOBAL_ADM2 = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/gis_cache/global_municipal_boundaries");
let JADE_GIS = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/JADE/_shared/gis");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/regions/castle_metadata.json5");
let SUPPRESSED_FACTION_SIDS = new Set([4124, 4126, 6584, 6812]);

//Initialise functions
{
  /**
   * Computes length of `arg0_geom`'s boundary intersecting `arg1_mask`.
   * @alias castle.helpers.boundaryIntersectLength
   *
   * @param {Object} arg0_geom
   * @param {Object} arg1_mask
   *
   * @returns {Promise<number>}
   */
  let boundaryIntersectLength = async function (arg0_geom, arg1_mask) {
    //Guard clauses
    if (!arg0_geom || !arg1_mask) return 0.0;

    //Declare local instance variables
    let { geos, helpers } = await lib.GeosFramework.initGeos();
    let len_ptr = 0;
    let pa = 0;
    let pb = 0;
    let pboundary = 0;
    let pinter = 0;

    try {
      pa = helpers.geojsonToGeosGeom(arg0_geom, geos);
      pb = helpers.geojsonToGeosGeom(arg1_mask, geos);
      if (!pa || !pb) return 0.0;
      pboundary = geos.GEOSBoundary(pa);
      if (!pboundary) return 0.0;
      pinter = geos.GEOSIntersection(pboundary, pb);
      if (!pinter || geos.GEOSisEmpty(pinter)) return 0.0;
      len_ptr = geos.Module._malloc(8);
      let ok = geos.GEOSLength(pinter, len_ptr);
      //Return statement
      return ok ? geos.Module.getValue(len_ptr, "double") : 0.0;
    } catch (e) {
      //Return statement
      return 0.0;
    } finally {
      if (len_ptr) geos.Module._free(len_ptr);
      if (pinter) geos.GEOSGeom_destroy(pinter);
      if (pboundary) geos.GEOSGeom_destroy(pboundary);
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  };

  /**
   * Normalises CHGIS old-style Japanese romaji (oo/ou/shyou/chyou) to clean Latin title case.
   * @alias castle.helpers.cleanRomajiSeat
   *
   * @param {string} arg0_rmji
   * @param {Array<Array<string>>} arg1_replacements
   *
   * @returns {string}
   */
  let cleanRomajiSeat = function (arg0_rmji, arg1_replacements) {
    //Convert from parameters
    let replacements = arg1_replacements || [];
    let s = String(arg0_rmji || "").trim().toLowerCase();
    if (!s) return "";

    for (let i = 0; i < replacements.length; i++) {
      let [old_tok, new_tok] = replacements[i];
      s = s.split(old_tok).join(new_tok);
    }
    //Return statement
    return s.slice(0, 1).toUpperCase() + s.slice(1);
  };

  /**
   * Computes exact South/North Korea 1945..1953 (38th parallel) and 1953..2026 (DMZ) masks.
   * @alias castle.helpers.computeKoreaRegimeMasks
   *
   * @param {Array<Object>} arg0_kr_entities
   *
   * @returns {Promise<Object>}
   */
  let computeKoreaRegimeMasks = async function (arg0_kr_entities) {
    let maskAt = async function (arg0_prefix, arg1_ts) {
      let gs = [];
      for (let i = 0; i < arg0_kr_entities.length; i++) {
        let ent = arg0_kr_entities[i];
        if (!ent.entity_uid.startsWith(arg0_prefix)) continue;
        for (let x = 0; x < ent.intervals.length; x++) {
          let iv = ent.intervals[x];
          if (iv.t_start <= arg1_ts && arg1_ts < iv.t_end && iv.geom) gs.push(iv.geom);
        }
      }
      return (gs.length > 0) ? await repairUnion(gs) : null;
    };

    let rok_38 = await maskAt("CASTLE::ROK_", lib.ts(1950, 6, 1));
    let dprk_38 = await maskAt("CASTLE::DPRK_", lib.ts(1950, 6, 1));
    if (rok_38 && dprk_38) dprk_38 = await repairDiff(dprk_38, rok_38);

    let rok_dmz = await maskAt("CASTLE::ROK_", lib.ts(2000, 6, 1));
    let dprk_dmz = await maskAt("CASTLE::DPRK_", lib.ts(2000, 6, 1));
    if (rok_dmz && dprk_dmz) dprk_dmz = await repairDiff(dprk_dmz, rok_dmz);

    //Return statement
    return {
      dprk_38: dprk_38,
      dprk_dmz: dprk_dmz,
      rok_38: rok_38,
      rok_dmz: rok_dmz
    };
  };

  /**
   * Drops detached tiny sliver polygons below `arg1_min_km2` while keeping largest component.
   * @alias castle.helpers.dropTinySlivers
   *
   * @param {Object|null} arg0_geom
   * @param {number} [arg1_min_km2=5.0]
   *
   * @returns {Promise<Object|null>}
   */
  let dropTinySlivers = async function (arg0_geom, arg1_min_km2) {
    //Convert from parameters
    let min_km2 = (arg1_min_km2 !== undefined) ? arg1_min_km2 : 5.0;
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;
    if (g.type === "Polygon") return g;

    let parts = (g.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
    if (parts.length === 0) return null;
    let kept = [];
    let best_p = parts[0];
    let best_area = -1.0;
    for (let i = 0; i < parts.length; i++) {
      let p = parts[i];
      let a_deg = await lib.GeosFramework.area(p);
      if (a_deg > best_area) {
        best_area = a_deg;
        best_p = p;
      }
      if ((await lib.approxKm2(p)) >= min_km2) kept.push(p);
    }
    if (kept.length === 0) return best_p;
    //Return statement
    return repairUnion(kept);
  };

  /**
   * Builds Kanji -> clean ASCII Latin lookup for Japanese municipalities and counties.
   * @alias castle.helpers.loadJpKanjiRomaji
   *
   * @param {Object} arg0_meta
   *
   * @returns {Object}
   */
  let loadJpKanjiRomaji = function (arg0_meta) {
    //Declare local instance variables
    let mapping = Object.assign({}, arg0_meta.ohm_jp_adm23_names || {});
    let zf_jp = lib.openZip(path.join(CASTLE_CENSUS, "geonames_JP.zip"));
    let jp_lines = zf_jp.readAsText("JP.txt", "utf8").split(/\r?\n/);

    for (let i = 0; i < jp_lines.length; i++) {
      let cols = jp_lines[i].split("\t");
      if (cols.length > 4 && cols[3]) {
        let asci = toAsciiLatin(cols[2].trim());
        let alts = cols[3].split(",");
        for (let x = 0; x < alts.length; x++) {
          let alt = alts[x].trim();
          if (alt && /[\u4e00-\u9fff]/.test(alt) && mapping[alt] === undefined) {
            mapping[alt] = asci;
          }
        }
      }
    }

    let zf_pm = lib.openZip(path.join(CASTLE_CENSUS, "gh_piuccio_jp_municipalities.zip"));
    let pm = JSON.parse(zf_pm.readAsText("open-data-jp-municipalities-master/municipalities.json", "utf8"));
    let by_jis = {};
    for (let i = 0; i < pm.length; i++) {
      let m = pm[i];
      let jis5 = String(m.code).padStart(6, "0").slice(0, 5);
      let rom = toAsciiLatin(m.name_romaji);
      by_jis[jis5] = {
        endonym: m.name_kanji,
        name: rom,
        pref: toAsciiLatin(m.prefecture_romaji)
      };
      if (mapping[m.name_kanji] === undefined) mapping[m.name_kanji] = rom;
    }

    //Return statement
    return { by_jis: by_jis, mapping: mapping };
  };

  /**
   * Loads all raw HGIS vector datasets (NE1, OHM, Harvard CHGIS, georef SVGs/plates).
   * @alias castle.helpers.loadSources
   *
   * @returns {Promise<Object>}
   */
  let loadSources = async function () {
    //Declare local instance variables
    let ne1_path = path.join(JADE_GIS, "ne_10m_admin_1_states_provinces.geojson");
    let ne1 = lib.loadJson(ne1_path);

    let jp_adm1 = {};
    let kp_adm1 = {};
    let kr_adm1 = {};
    let norm_jp = {
      "Hokkaidō": "Hokkaido", "Hyōgo": "Hyogo", "Kōchi": "Kochi",
      "Kyōto": "Kyoto", "Ōita": "Oita", "Ōsaka": "Osaka",
      "Tōkyō": "Tokyo", "Tokyo": "Tokyo"
    };
    let n_kurils = null;
    let s_kurils = null;

    let feats = ne1.features || [];
    for (let i = 0; i < feats.length; i++) {
      let ft = feats[i];
      let props = ft.properties || {};
      let adm = props.admin;
      let nm = props.name;
      if (!nm || !ft.geometry) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      if (adm === "Japan") {
        jp_adm1[norm_jp[nm] || nm] = g;
      } else if (adm === "South Korea") {
        kr_adm1[nm] = g;
      } else if (adm === "North Korea") {
        kp_adm1[nm] = g;
      } else if (adm === "Russia" && nm.includes("Sakhalin")) {
        let parts = (g.type === "MultiPolygon") ? g.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; }) : [g];
        let sk_list = [];
        let nk_list = [];
        for (let x = 0; x < parts.length; x++) {
          let p = parts[x];
          let c = await lib.GeosFramework.centroid(p);
          if (!c || c[0] <= 144.8 || c[1] >= 51.5) continue;
          if (c[0] <= 149.0 && c[1] <= 45.6) sk_list.push(p);
          else nk_list.push(p);
        }
        s_kurils = (sk_list.length > 0) ? await repairUnion(sk_list) : null;
        n_kurils = (nk_list.length > 0) ? await repairUnion(nk_list) : null;
      }
    }

    let amami_geom = null;
    if (jp_adm1.Okinawa && jp_adm1.Kagoshima) {
      let ok_g = jp_adm1.Okinawa;
      let ok_parts = (ok_g.type === "MultiPolygon") ? ok_g.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; }) : [ok_g];
      let amami_parts = [];
      let oki_parts = [];
      for (let i = 0; i < ok_parts.length; i++) {
        let p = ok_parts[i];
        let c = await lib.GeosFramework.centroid(p);
        if (c && (c[1] >= 27.15 || (c[1] >= 27.0 && c[0] >= 128.2))) amami_parts.push(p);
        else oki_parts.push(p);
      }
      if (amami_parts.length > 0 && oki_parts.length > 0) {
        amami_geom = await repairUnion(amami_parts);
        jp_adm1.Okinawa = await repairUnion(oki_parts);
        jp_adm1.Kagoshima = await repairUnion([jp_adm1.Kagoshima, amami_geom]);
      }
    }

    let jp_land = await repairUnion(Object.values(jp_adm1));
    let jp_land_no_amami = await repairDiff(jp_land, amami_geom);
    let kr_land = await repairUnion(Object.values(kr_adm1).concat(Object.values(kp_adm1)));

    let ohm = {};
    let ohm_fns = ["ohm_castle_polygons.geojson", "samhan_daifang.geojson"];
    for (let i = 0; i < ohm_fns.length; i++) {
      let fp = path.join(CASTLE_SUBADMIN, "ohm_cache", ohm_fns[i]);
      let gj = lib.loadJson(fp);
      let ofts = gj.features || [];
      for (let x = 0; x < ofts.length; x++) {
        let ft = ofts[x];
        let g = await lib.repairGeom(ft.geometry);
        if (g) ohm[parseInt(ft.properties.ohm_id, 10)] = [ft.properties, g];
      }
    }

    let ohm_adm23 = [];
    let p_adm23 = path.join(CASTLE_SUBADMIN, "ohm_cache", "ohm_castle_adm23_polygons.geojson");
    if (fs.existsSync(p_adm23)) {
      let gj23 = lib.loadJson(p_adm23);
      let fts23 = gj23.features || [];
      for (let i = 0; i < fts23.length; i++) {
        let ft = fts23[i];
        let g = await lib.repairGeom(ft.geometry);
        if (g) ohm_adm23.push({ geom: g, props: ft.properties || {} });
      }
    }

    let traced = {};
    let georef_dir = path.join(CASTLE_SUBADMIN, "georef");
    let georef_files = fs.readdirSync(georef_dir);
    for (let i = 0; i < georef_files.length; i++) {
      let fn = georef_files[i];
      if (fn.startsWith("traced_") && fn.endsWith(".geojson")) {
        let tag = fn.slice("traced_".length, -".geojson".length);
        let gj = lib.loadJson(path.join(georef_dir, fn));
        traced[tag] = [];
        let tfts = gj.features || [];
        for (let x = 0; x < tfts.length; x++) {
          let ft = tfts[x];
          let g = await lib.repairGeom(ft.geometry);
          if (g) traced[tag].push({ geom: g, props: ft.properties || {} });
        }
      }
    }

    let hdir = path.join(CASTLE_SUBADMIN, "raw_sources", "harvard_japan_hgis");
    let kuni_chgis = {};
    let spell_kuni = {
      "Bitchuu": "Bitchu", "Etchizen": "Echizen", "Hyuuga": "Hyuga",
      "Koozuke": "Kozuke", "Oomi": "Omi", "Oosumi": "Osumi",
      "Shimoosa": "Shimosa", "Suoo": "Suo", "Tootoomi": "Totomi"
    };
    let kuni_feats = await lib.loadZipShapefileFeatures(
      path.join(hdir, "2CVTR0_jp_toku_kuni_pgn.ZIP"),
      /jp_toku_kuni_pgn\.shp$/i,
      "utf8"
    );
    for (let i = 0; i < kuni_feats.length; i++) {
      let [props, g] = kuni_feats[i];
      let pref = String(props.CITY1 !== undefined ? props.CITY1 : (Object.values(props)[1] || "")).trim();
      let cir = String(props.PREF !== undefined ? props.PREF : (Object.values(props)[2] || "")).trim();
      if (pref === "Matsumae") continue;
      let nm = spell_kuni[pref] || pref;
      if (nm === "Awa") nm = (cir === "Tookaidoo") ? "Awa (Kanto)" : "Awa (Shikoku)";
      kuni_chgis[nm] = await repairUnion([kuni_chgis[nm], g]);
    }

    let ezochi = null;
    let doo_feats = await lib.loadZipShapefileFeatures(
      path.join(hdir, "2CVTR0_jp_toku_doo_pgn.ZIP"),
      /jp_toku_doo_pgn\.shp$/i,
      "utf8"
    );
    for (let i = 0; i < doo_feats.length; i++) {
      let [props, g] = doo_feats[i];
      let pref0 = String(props.PREF !== undefined ? props.PREF : (Object.values(props)[0] || "")).trim();
      if (pref0 === "ezochi") ezochi = await repairInter(g, jp_land);
    }

    let dmyo_1664 = [];
    let dmyo_feats = await lib.loadZipShapefileFeatures(
      path.join(hdir, "2CVTR0_jp_toku_dmyo_pgn.ZIP"),
      /jp_dmyo_1664\.shp$/i,
      "utf8"
    );
    for (let i = 0; i < dmyo_feats.length; i++) {
      let [props, g_raw] = dmyo_feats[i];
      let g = await repairInter(g_raw, jp_land);
      if (g) dmyo_1664.push({ geom: g, props: props });
    }

    //Return statement
    return {
      amami_geom: amami_geom,
      dmyo_1664: dmyo_1664,
      ezochi: ezochi,
      jp_adm1: jp_adm1,
      jp_land: jp_land,
      jp_land_no_amami: jp_land_no_amami,
      kp_adm1: kp_adm1,
      kr_adm1: kr_adm1,
      kr_land: kr_land,
      kuni_chgis: kuni_chgis,
      n_kurils: n_kurils,
      ohm: ohm,
      ohm_adm23: ohm_adm23,
      s_kurils: s_kurils,
      traced: traced
    };
  };

  /**
   * Safely subtracts `arg1_sub` from `arg0_geom` and returns clean polygonal geometry or `null`.
   * @alias castle.helpers.repairDiff
   *
   * @param {Object|null} arg0_geom
   * @param {Object|null} arg1_sub
   *
   * @returns {Promise<Object|null>}
   */
  let repairDiff = async function (arg0_geom, arg1_sub) {
    if (!arg0_geom) return null;
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;
    if (!arg1_sub) return g;
    let s = await lib.repairGeom(arg1_sub);
    if (!s) return g;
    try {
      let d = await lib.GeosFramework.difference(g, s);
      //Return statement
      return d ? await lib.repairGeom(d) : null;
    } catch (e) {
      //Return statement
      return null;
    }
  };

  /**
   * Safely intersects `arg0_geom` with `arg1_clip` and returns clean polygonal geometry or `null`.
   * @alias castle.helpers.repairInter
   *
   * @param {Object|null} arg0_geom
   * @param {Object|null} arg1_clip
   *
   * @returns {Promise<Object|null>}
   */
  let repairInter = async function (arg0_geom, arg1_clip) {
    if (!arg0_geom || !arg1_clip) return null;
    let g = await lib.repairGeom(arg0_geom);
    let c = await lib.repairGeom(arg1_clip);
    if (!g || !c) return null;
    try {
      let inter = await lib.GeosFramework.intersection(g, c);
      //Return statement
      return inter ? await lib.repairGeom(inter) : null;
    } catch (e) {
      //Return statement
      return null;
    }
  };

  /**
   * Safely unions an array of GeoJSON geometries and returns clean polygonal geometry or `null`.
   * @alias castle.helpers.repairUnion
   *
   * @param {Array<Object|null>} arg0_geoms
   *
   * @returns {Promise<Object|null>}
   */
  let repairUnion = async function (arg0_geoms) {
    let valid = [];
    for (let i = 0; i < (arg0_geoms || []).length; i++) {
      if (!arg0_geoms[i]) continue;
      let g = await lib.repairGeom(arg0_geoms[i]);
      if (g) valid.push(g);
    }
    if (valid.length === 0) return null;
    if (valid.length === 1) return valid[0];
    try {
      let u = await lib.GeosFramework.unionGeoms(valid);
      //Return statement
      return u ? await lib.repairGeom(u) : null;
    } catch (e) {
      //Return statement
      return null;
    }
  };

  /**
   * Returns clean ASCII Latin name for a pre-1945 Japanese OHM relation.
   * @alias castle.helpers.resolveOhmJpName
   *
   * @param {Object} arg0_props
   * @param {Object} arg1_kj_map
   *
   * @returns {string}
   */
  let resolveOhmJpName = function (arg0_props, arg1_kj_map) {
    //Convert from parameters
    let kj_map = arg1_kj_map || {};
    let props = arg0_props || {};

    //Declare local instance variables
    let nm_en = toAsciiLatin(props["name:en"] || props.int_name || "");
    let nm_raw = String(props.name || "").trim();

    if (nm_en && /[a-z]/i.test(nm_en)) {
      let has_non_latin_ext = false;
      for (let i = 0; i < nm_en.length; i++) {
        if (nm_en.charCodeAt(i) > 0x024F) { has_non_latin_ext = true; break; }
      }
      if (!has_non_latin_ext) return nm_en;
    }
    if (kj_map[nm_raw] !== undefined) return kj_map[nm_raw];

    let suffix_map = { "区": "Ward", "市": "City", "村": "Village", "町": "Town", "郡": "District" };
    if (nm_raw && suffix_map[nm_raw[nm_raw.length - 1]]) {
      let base = nm_raw.slice(0, -1);
      if (kj_map[base] !== undefined) {
        let b_rom = kj_map[base].replace(/\s+(Shi|Cho|Machi|Mura|Son|Ku|Gun|District|City|Town|Village|Ward)$/i, "");
        //Return statement
        return `${b_rom} ${suffix_map[nm_raw[nm_raw.length - 1]]}`;
      }
    }
    //Return statement
    return "";
  };

  /**
   * Transliterates Hangul text into clean ASCII Revised Romanization.
   * @alias castle.helpers.romanizeHangul
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let romanizeHangul = function (arg0_text) {
    //Declare local instance variables
    let finals = ["", "k", "k", "ks", "n", "nj", "nh", "t", "l", "lk", "lm", "lb", "ls", "lt", "lp", "lh", "m", "p", "ps", "t", "ss", "ng", "t", "t", "k", "t", "p", "t"];
    let initials = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
    let medials = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
    let out = [];
    let text = String(arg0_text || "");

    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        let idx = code - 0xAC00;
        let ini = Math.trunc(idx/(21*28));
        let med = Math.trunc((idx%(21*28))/28);
        let fin = idx%28;
        out.push(initials[ini] + medials[med] + finals[fin]);
      } else {
        out.push(text[i]);
      }
    }
    let res = out.join("").trim();
    //Return statement
    return res ? (res.slice(0, 1).toUpperCase() + res.slice(1)) : "";
  };

  /**
   * Converts Latin Extended macrons/diacritics and middle dots into clean ASCII Latin.
   * @alias castle.helpers.toAsciiLatin
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let toAsciiLatin = function (arg0_text) {
    let s = String(arg0_text || "").trim();
    let repl = {
      "ā": "a", "Ā": "A", "ē": "e", "Ē": "E", "ī": "i", "Ī": "I",
      "ō": "o", "Ō": "O", "ŏ": "o", "Ŏ": "O", "ū": "u", "Ū": "U",
      "ŭ": "u", "Ŭ": "U", "·": "-", "・": "-"
    };
    for (let [k, v] of Object.entries(repl)) s = s.split(k).join(v);
    //Return statement
    return s;
  };

  module.exports = {
    ALLOWED_POST_WWII_ADMIN_SIDS: ALLOWED_POST_WWII_ADMIN_SIDS,
    boundaryIntersectLength: boundaryIntersectLength,
    CASTLE_CENSUS: CASTLE_CENSUS,
    CASTLE_SUBADMIN: CASTLE_SUBADMIN,
    cleanRomajiSeat: cleanRomajiSeat,
    computeKoreaRegimeMasks: computeKoreaRegimeMasks,
    dropTinySlivers: dropTinySlivers,
    GLOBAL_ADM2: GLOBAL_ADM2,
    JADE_GIS: JADE_GIS,
    loadJpKanjiRomaji: loadJpKanjiRomaji,
    loadSources: loadSources,
    META_PATH: META_PATH,
    repairDiff: repairDiff,
    repairInter: repairInter,
    repairUnion: repairUnion,
    resolveOhmJpName: resolveOhmJpName,
    romanizeHangul: romanizeHangul,
    SUPPRESSED_FACTION_SIDS: SUPPRESSED_FACTION_SIDS,
    toAsciiLatin: toAsciiLatin
  };
}
