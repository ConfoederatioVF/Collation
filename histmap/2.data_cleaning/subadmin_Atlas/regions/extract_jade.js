//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));
let J_ADM3 = require(path.join(__dirname, "jade_adm3_helpers.js"));
let jfe = require(path.join(__dirname, "jade", "jade_frontier_early.js"));
let jimq = require(path.join(__dirname, "jade", "jade_imperial_ming_qing.js"));
let jl = require(path.join(__dirname, "jade", "jade_loaders.js"));
let jmod = require(path.join(__dirname, "jade", "jade_modern.js"));
let ju = require(path.join(__dirname, "jade", "jade_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;
let ts = ju.ts;
let uf_time = lib.uf_time;

let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "jade_metadata.json5");
let OHM_GJ_PATH = path.join(J_ADM3.JADE_SHARED_DIR, "subadmin", "ohm_cache", "ohm_jade_polygons.geojson");

//Initialise functions
{
  /**
   * Vector extraction and timeline assembly engine for JADE.
   */
  class JadeExtractor {
    constructor () {
      //Declare local instance variables
      this.chgis_1820_pref = null;
      this.chgis_1820_prov = null;
      this.chgis_1911_pref = null;
      this.chgis_1911_prov = null;
      this.chgis_ts = null;
      this.defacto_clean = null;
      this.defacto_idx = null;
      this.entities_raw = [];
      this.gb_mng1 = null;
      this.gb_twn1 = null;
      this.global_excl = null;
      this.hw_zh = null;
      this.meta = null;
      this.name_fixes = null;
      this.ohm_feats = [];
      this.pair_fixes = null;
      this.s2t_map = null;
      this.srcs = null;
      this.steppe_pool = null;
      this.tibet_triad = null;
      this.twn_2010_2014 = null;
      this.twn_2014_2026 = null;
      this.twn_colonial = null;
      this.twn_pre2010 = null;
    }

    /**
     * Initialises metadata, `DefactoIndex`, CHGIS/Hartwell/geoBoundaries caches, and OHM polygons.
     * @alias JadeExtractor.init
     */
    async init () {
      //Function body
      await GeosFramework.initGeos();
      this.meta = sc.loadJson5(META_PATH);
      this.srcs = this.meta.source_citations;
      this.name_fixes = this.meta.name_exact_fixes || {};
      this.pair_fixes = this.meta.pair_fixes || {};
      this.hw_zh = this.meta.hartwell_admin_zh_suffix || {};
      this.s2t_map = this.meta.s2t_char_map || {};

      this.defacto_idx = await lib.DefactoIndex.load();
      this.global_excl = ju.buildGlobalExcludedIds(this.defacto_idx);
      this.defacto_clean = new ju.DefactoFilterProxy(this.defacto_idx, this.global_excl);

      this.chgis_ts = await jl.loadChgisTimeSeries();
      this.chgis_1820_prov = await jl.loadChgisSnapshotShapefile("chgis_v6_1820_utf8_v6_1820_prov_pgn_utf.zip", true);
      this.chgis_1820_pref = await jl.loadChgisSnapshotShapefile("chgis_v6_1820_utf8_v6_1820_pref_pgn_utf.zip", false);
      this.chgis_1911_prov = await jl.loadChgisSnapshotShapefile("chgis_v6_1911_utf8_v6_1911_prov_pgn_utf.zip", true);
      this.chgis_1911_pref = await jl.loadChgisSnapshotShapefile("chgis_v6_1911_utf8_v6_1911_pref_pgn_utf.zip", false);

      this.gb_twn1 = await jl.loadGbGeojson("gb_TWN_ADM1.geojson");
      this.gb_mng1 = await jl.loadGbGeojson("gb_MNG_ADM1.geojson");
      let twn_regimes = await jl.buildTaiwanRegimes(this.gb_twn1);
      this.twn_pre2010 = twn_regimes.pre2010;
      this.twn_2010_2014 = twn_regimes.mid2010_2014;
      this.twn_2014_2026 = twn_regimes.mod2014_2026;
      this.twn_colonial = twn_regimes.colonial;

      this.tibet_triad = await jl.buildTibetTriad(this.chgis_1820_pref, this.chgis_1911_pref, this.hw_zh);
      this.steppe_pool = await jl.buildSteppePool(this.chgis_1820_pref, this.chgis_1911_pref);

      if (fs.existsSync(OHM_GJ_PATH)) {
        this.ohm_feats = JSON.parse(fs.readFileSync(OHM_GJ_PATH, "utf8")).features || [];
      }
    }

    /**
     * Returns repaired union of `atlas_defacto` polygons matching optional include/exclude `state_id`s.
     * @alias JadeExtractor.defactoUnion
     *
     * @param {number} arg0_ts
     * @param {Array<number>} [arg1_include_ids]
     * @param {Array<number>} [arg2_exclude_ids]
     * @param {Array<number>} [arg3_bbox]
     *
     * @returns {Promise<Object|null>}
     */
    async defactoUnion (arg0_ts, arg1_include_ids, arg2_exclude_ids, arg3_bbox) {
      //Convert from parameters
      let bbox = arg3_bbox || [70, 17, 146, 58];
      let exc = arg2_exclude_ids ? new Set(arg2_exclude_ids.map(Number)) : new Set();
      let inc = arg1_include_ids ? new Set(arg1_include_ids.map(Number)) : null;
      let ts_val = Math.trunc(arg0_ts);

      //Declare local instance variables
      let bx = GeosFramework.makeBox(bbox[0], bbox[1], bbox[2], bbox[3]);
      let polys = [];

      //Function body
      let cands = this.defacto_idx.queryActiveCandidates(bx, ts_val, 0.0);
      for (let i = 0; i < cands.length; i++) {
        let [iv, poly] = cands[i];
        let sid = parseInt(iv.state_id, 10);
        if (inc && !inc.has(sid)) continue;
        if (exc.has(sid) || this.global_excl.has(sid)) continue;
        polys.push(poly);
      }

      //Return statement
      return (polys.length > 0) ? await lib.uGeoms(polys) : null;
    }

    /**
     * Returns total fractional overlap of `arg0_geom` against `arg2_state_ids` at `arg1_ts`.
     * @alias JadeExtractor.overlapRatioAt
     *
     * @param {Object} arg0_geom
     * @param {number} arg1_ts
     * @param {Iterable<number>} arg2_state_ids
     *
     * @returns {Promise<number>}
     */
    async overlapRatioAt (arg0_geom, arg1_ts, arg2_state_ids) {
      //Return statement
      return ju.overlapRatioWithIdx(this.defacto_idx, arg0_geom, arg1_ts, arg2_state_ids);
    }

    /**
     * Finds earliest timestamp in `[t_start, t_end)` where `arg1_state_ids` overlaps `arg0_geom >= arg4_min_ov`.
     * @alias JadeExtractor.firstPolityEntryTs
     *
     * @param {Object} arg0_geom
     * @param {Iterable<number>} arg1_state_ids
     * @param {number} arg2_t_start
     * @param {number} arg3_t_end
     * @param {number} [arg4_min_ov=0.25]
     *
     * @returns {Promise<number|null>}
     */
    async firstPolityEntryTs (arg0_geom, arg1_state_ids, arg2_t_start, arg3_t_end, arg4_min_ov) {
      //Convert from parameters
      let geom = arg0_geom;
      let min_ov = (arg4_min_ov !== undefined) ? arg4_min_ov : 0.25;
      let sids = new Set(Array.from(arg1_state_ids).map(Number));
      let t0 = Math.trunc(arg2_t_start);
      let t1 = Math.trunc(arg3_t_end);

      //Guard clauses
      if (!geom) return null;

      //Declare local instance variables
      let bb = GeosFramework.bounds(geom);
      let cand_set = new Set([t0]);

      //Function body
      if (bb) {
        let g_idxs = this.defacto_idx._tree.search(bb[0], bb[1], bb[2], bb[3]);
        for (let i = 0; i < g_idxs.length; i++) {
          let iv_idxs = this.defacto_idx._geom_to_intervals[g_idxs[i]] || [];
          for (let x = 0; x < iv_idxs.length; x++) {
            let civ = this.defacto_idx.intervals[iv_idxs[x]];
            if (sids.has(parseInt(civ.state_id, 10)) && parseInt(civ.t_end, 10) > t0 && parseInt(civ.t_start, 10) < t1) {
              let t_c = Math.max(t0, parseInt(civ.t_start, 10));
              cand_set.add(t_c);
              if (t_c + uf_time.DAY_MINUTES < t1) cand_set.add(t_c + uf_time.DAY_MINUTES);
            }
          }
        }
      }

      let sorted_cands = Array.from(cand_set).sort(function (a, b) { return a - b; });
      for (let i = 0; i < sorted_cands.length; i++) {
        let t_c = sorted_cands[i];
        if ((await this.overlapRatioAt(geom, t_c, sids)) >= min_ov) return t_c;
      }

      //Return statement
      return null;
    }

    /**
     * Queues one entity `[uid, raw_intervals, is_island, allow_remote, excl_sids]` for resolution.
     * @alias JadeExtractor.addEntity
     *
     * @param {string} arg0_uid
     * @param {Array<Object>} arg1_intervals
     * @param {boolean} [arg2_is_island=false]
     * @param {boolean|null} [arg3_allow_remote=null]
     * @param {Iterable<number>|null} [arg4_excl_sids=null]
     */
    async addEntity (arg0_uid, arg1_intervals, arg2_is_island, arg3_allow_remote, arg4_excl_sids) {
      //Convert from parameters
      let allow_remote = arg3_allow_remote;
      let excl_sids = arg4_excl_sids;
      let intervals = arg1_intervals;
      let is_island = Boolean(arg2_is_island);
      let uid_s = String(arg0_uid);

      //Guard clauses
      if (!intervals || intervals.length === 0) return;

      //Declare local instance variables
      let clean_ivs = [];
      let is_trad_region = ["twn", "roc", "jade_hk_", "jade_mo_"].some(function (k) { return uid_s.includes(k); });
      let t_1956 = ts(1956, 2, 1);

      //Function body
      for (let i = 0; i < intervals.length; i++) {
        let iv2 = Object.assign({}, intervals[i]);
        let nm = ju.cleanDisplayName(iv2.name || "", this.name_fixes);
        let endo = String(iv2.endonym || "").trim().replace(/ㄦ/g, "兒");
        let pk = `${nm}|${endo}`;
        if (this.pair_fixes[pk]) {
          nm = this.pair_fixes[pk][0];
          endo = this.pair_fixes[pk][1];
        }
        if (parseInt(iv2.t_start || 0, 10) < t_1956 || is_trad_region) {
          endo = ju.cleanTradHanzi(endo, this.s2t_map);
        }
        if (!is_island && iv2.geom) {
          iv2.geom = await ju.dropFarStrayParts(iv2.geom, 4.5, 0.15, 0.02);
        }
        iv2.name = nm;
        iv2.endonym = endo;
        clean_ivs.push(iv2);
      }

      let allow_rem = (allow_remote === undefined || allow_remote === null) ? is_island : Boolean(allow_remote);
      let excl_set = new Set();
      if (excl_sids) {
        for (let x of excl_sids) excl_set.add(parseInt(x, 10));
      }
      this.entities_raw.push([uid_s, clean_ivs, is_island, allow_rem, excl_set]);
    }

    /**
     * Runs full JADE vector extraction, `DefactoIndex` resolution, and shard writing.
     * @alias JadeExtractor.run
     */
    async run () {
      //Declare local instance variables
      let t0 = Date.now();

      //Function body
      if (!this.meta) await this.init();
      console.log("[extract_jade] Building raw JADE entity timelines...");

      await jfe.addFrontierEras(this);
      await jfe.addEarlyImperial(this);
      await jimq.addMiddleImperialHartwell(this);
      await jimq.addMing(this);
      await jimq.addQing(this);
      await jmod.addRepublicanAndManchukuo(this);
      await jmod.addModernPrcTaiwanMongolia(this);
      await jmod.addHistoricalCountiesAdm3(this);
      await jmod.addModernAdm2Adm3Subunits(this);

      console.log(`[extract_jade] Queued ${this.entities_raw.length} raw entities in ${((Date.now() - t0)/1000.0).toFixed(1)}s; resolving against DefactoIndex...`);

      let res = await ju.resolveJadeEntities(this.entities_raw, this.defacto_idx, this.defacto_clean);
      let records = res.records;
      let excluded = res.excluded;

      let seen_uids = new Set();
      let dup_uids = [];
      for (let i = 0; i < records.length; i++) {
        let u_chk = records[i].entity_uid;
        if (seen_uids.has(u_chk)) dup_uids.push(u_chk);
        seen_uids.add(u_chk);
      }
      if (dup_uids.length > 0) {
        console.error(`Duplicate entity_uids detected upstream: ${dup_uids.length} e.g. ${dup_uids.slice(0, 10).join(", ")}`);
        return null;
      }

      let shard_path = sc.writeShardJsonl("JADE", records, excluded);
      console.log(`[extract_jade] Done in ${((Date.now() - t0)/1000.0).toFixed(1)}s: kept=${records.length}, excluded=${excluded.length} -> ${shard_path}`);

      //Return statement
      return shard_path;
    }
  }

  let extract_jade = {
    JadeExtractor: JadeExtractor
  };

  if (typeof global !== "undefined") global.extract_jade = extract_jade;
  if (typeof module !== "undefined" && module.exports) module.exports = extract_jade;

  if (require.main === module) {
    (async function () {
      let guard = new ResourceGuard("extract_jade");
      guard.enter();
      try {
        let extractor = new JadeExtractor();
        await extractor.init();
        await extractor.run();
      } finally {
        guard.exit();
      }
    })().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
