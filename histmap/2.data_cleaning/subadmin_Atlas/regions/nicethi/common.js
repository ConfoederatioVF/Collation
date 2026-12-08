//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));

//Initialise constants
let EXCLUDED_ISOS = new Set(["MRT", "ESH", "SDN"]);
let GeosFramework = lib.GeosFramework;
let ISLAND_ISOS = new Set(["COM", "CPV", "MDG", "MUS", "MYT", "REU", "SHN", "STP", "SYC", "ATF", "IOT"]);
let ISLAND_UNIT_RE = /(bioko|annob[oó]n|corisco|unguja|pemba|zanzibar|mafia|likoma|bolama|bijag[oó]s|bubaque|lamu|mombasa|nosy|sainte[- ]marie|dahlak|bazaruto|chagos|rodrigues|agal[eé]ga|brandon|eparses|[eé]parses|crozet|kerguelen|amsterdam|pr[ií]ncipe|s[aã]o tom[eé]|anjouan|moh[eé]li|grande comore|mayotte|r[eé]union|saint helena)/i;
let NI_SHARED = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI", "_shared");
let NI_GIS = path.join(NI_SHARED, "gis", "scraped_hgis");
let NI_GB = path.join(NI_GIS, "modern_admins", "geoboundaries");
let NI_HDX = path.join(NI_GIS, "modern_admins", "hdx_codab");
let NI_GADM = path.join(NI_GIS, "modern_admins", "gadm41");
let NI_PLATES = path.join(NI_SHARED, "subadmin", "parsed");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "nicethi_metadata.json5");
let NICETHI_TABLES = lib.loadRegionTables("nicethi");
let REMOTE_ISOS = new Set(["COM", "CPV", "MUS", "MYT", "REU", "SHN", "STP", "SYC", "ATF", "IOT"]);
let REMOTE_UNIT_RE = /(bioko|annob[oó]n|corisco|unguja|pemba|zanzibar|mafia|chagos|rodrigues|agal[eé]ga|brandon|[eé]parses|crozet|kerguelen|amsterdam|pr[ií]ncipe|s[aã]o tom[eé]|anjouan|moh[eé]li|grande comore|mayotte|r[eé]union|saint helena)/i;
let sc = lib.sc;
let uf_time = lib.uf_time;

//Initialise classes
{
  /**
   * Filters `(Military Occupation)`, Bantustan, and transient rebel `state_id`s during sovereignty lookup.
   */
  class FilteredDefactoWrapper {
    /**
     * @param {Object} arg0_base
     * @param {Set<number>|Array<number>} arg1_exclude_sids
     * @param {Set<number>|Array<number>|null} [arg2_allow_sids=null]
     */
    constructor (arg0_base, arg1_exclude_sids, arg2_allow_sids) {
      this._base = arg0_base;
      this._excl = new Set(Array.from(arg1_exclude_sids || []).map(function (s) { return Math.trunc(s); }));
      this._allow = (arg2_allow_sids !== undefined && arg2_allow_sids !== null)
        ? new Set(Array.from(arg2_allow_sids).map(function (s) { return Math.trunc(s); }))
        : null;
      this._all_sids = new Set((arg0_base.polities || []).map(function (p) { return Math.trunc(p.state_id); }));
      this.bboxes = arg0_base.bboxes;
      this.geom_count = arg0_base.geom_count;
      this.intervals = arg0_base.intervals;
      this.polities = arg0_base.polities;
    }

    /**
     * Computes effective exclusion set combining global/allow-list and per-call exclusions.
     * @alias FilteredDefactoWrapper.computeExcl
     */
    computeExcl (arg0_extra_excl) {
      let excl = new Set();
      if (this._allow !== null) {
        for (let sid of this._all_sids) {
          if (!this._allow.has(sid)) excl.add(sid);
        }
      } else {
        for (let sid of this._excl) excl.add(sid);
      }
      if (arg0_extra_excl) {
        for (let sid of arg0_extra_excl) excl.add(Math.trunc(sid));
      }
      //Return statement
      return excl;
    }

    /**
     * Delegates `checkSovereignDuplicate` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.checkSovereignDuplicate
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou_thresh) {
      //Return statement
      return this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, arg2_iou_thresh);
    }

    /**
     * Delegates `expandSovereigntyTransitions` with filtered `state_id` exclusions.
     * @alias FilteredDefactoWrapper.expandSovereigntyTransitions
     */
    async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
      let excl = this.computeExcl(arg5_exclude_state_ids);
      //Return statement
      return this._base.expandSovereigntyTransitions(arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, excl);
    }

    /**
     * Delegates `getGeom` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.getGeom
     */
    getGeom (arg0_idx) {
      //Return statement
      return this._base.getGeom(arg0_idx);
    }

    /**
     * Delegates `getPolityInfo` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.getPolityInfo
     */
    getPolityInfo (arg0_state_id) {
      //Return statement
      return this._base.getPolityInfo(arg0_state_id);
    }

    /**
     * Delegates `matchPolity` with filtered `state_id` exclusions.
     * @alias FilteredDefactoWrapper.matchPolity
     */
    async matchPolity (arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_state_ids) {
      let excl = this.computeExcl(arg4_exclude_state_ids);
      //Return statement
      return this._base.matchPolity(arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, excl);
    }

    /**
     * Delegates `queryActiveCandidates` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.queryActiveCandidates
     */
    queryActiveCandidates (arg0_geom, arg1_ts, arg2_buffer_deg) {
      //Return statement
      return this._base.queryActiveCandidates(arg0_geom, arg1_ts, arg2_buffer_deg);
    }
  }

  let nicethi_common = {
    EXCLUDED_ISOS,
    FilteredDefactoWrapper,
    ISLAND_ISOS,
    ISLAND_UNIT_RE,
    META_PATH,
    NI_GADM,
    NI_GB,
    NI_GIS,
    NI_HDX,
    NI_PLATES,
    NI_SHARED,
    NICETHI_TABLES,
    REMOTE_ISOS,
    REMOTE_UNIT_RE,

    /**
     * Appends an interval to `arg0_store[arg1_uid]` preserving metadata flags.
     * @alias nicethi_common.addInterval
     */
    addInterval (arg0_store, arg1_uid, arg2_iv, arg3_flags) {
      let flags = arg3_flags || {};
      if (!arg0_store[arg1_uid]) {
        arg0_store[arg1_uid] = {
          adm_level: Math.trunc(arg2_iv.adm_level),
          allow_remote_polity: Boolean(flags.allow_remote_polity),
          allow_sids: new Set(flags.allow_sids || []),
          cross_region_key: flags.cross_region_key || null,
          entity_uid: arg1_uid,
          intervals: [],
          is_island: Boolean(flags.is_island)
        };
      } else {
        if (flags.is_island) arg0_store[arg1_uid].is_island = true;
        if (flags.allow_remote_polity) arg0_store[arg1_uid].allow_remote_polity = true;
        if (flags.cross_region_key && !arg0_store[arg1_uid].cross_region_key) {
          arg0_store[arg1_uid].cross_region_key = flags.cross_region_key;
        }
        if (flags.allow_sids) {
          for (let sid of flags.allow_sids) arg0_store[arg1_uid].allow_sids.add(sid);
        }
      }
      arg0_store[arg1_uid].intervals.push(arg2_iv);
    },

    /**
     * Cleans shapefile punctuation glitches, CamelCase typos, hyphen casing, and stray whitespace.
     * @alias nicethi_common.cleanDisplay
     */
    cleanDisplay (arg0_text, arg1_fixes) {
      let fixes = arg1_fixes || null;
      let s = String(arg0_text || "").replace(/\u200e/g, "").replace(/\u200f/g, "").replace(/\xa0/g, " ").trim();
      if (fixes && fixes[s]) return fixes[s];
      s = s.replace(/_/g, " ");
      s = s.replace(/\s*&\s*/g, " and ");
      s = s.replace(/\s*\/\s*/g, "-");
      s = s.replace(/(\S)\(/g, "$1 (");
      s = s.replace(/(?<!\b[eiu])([a-zà-öø-ÿ])([A-ZÀ-ÖØ-Þ])/g, "$1 $2");
      s = s.replace(/\s+/g, " ").replace(/^[ /-|,;]+|[ /-|,;]+$/g, "");
      if (s && s === s.toUpperCase() && s.length >= 3 && /[A-Z]/.test(s)) {
        s = s.toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); });
      }
      if (fixes && fixes[s]) return fixes[s];

      let low_particles = new Set([
        "de", "du", "des", "la", "le", "les", "et", "en", "sur", "aux", "au",
        "da", "do", "dos", "das", "e", "o", "a", "dia", "se", "ea", "el", "al", "ul",
        "n", "d", "l", "s"
      ]);
      s = s.replace(/-([a-zà-öø-ÿ]+)/g, function (m, part) {
        if (low_particles.has(part) || part.length <= 1) return `-${part}`;
        return `-${part[0].toUpperCase()}${part.slice(1)}`;
      });
      if (fixes && fixes[s]) return fixes[s];

      //Return statement
      return s;
    },

    /**
     * Applies proper French contraction and elision (`du`, `des`, `de la`, `de l'`, `d'`) for administrative titles.
     * @alias nicethi_common.frenchDe
     */
    frenchDe (arg0_prefix, arg1_name) {
      let n = String(arg1_name || "").trim();
      if (!n) return arg0_prefix;
      if (n.startsWith("Le ")) return `${arg0_prefix} du ${n.slice(3)}`;
      if (n.startsWith("Les ")) return `${arg0_prefix} des ${n.slice(4)}`;
      if (n.startsWith("La ")) return `${arg0_prefix} de la ${n.slice(3)}`;
      if (n.startsWith("L'") || n.startsWith("L’")) return `${arg0_prefix} de l'${n.slice(2)}`;
      if (n.startsWith("Haut-")) return `${arg0_prefix} du ${n}`;
      if (n.startsWith("Haute-")) return `${arg0_prefix} de la ${n}`;
      if (n.startsWith("Hauts-")) return `${arg0_prefix} des ${n}`;
      if ("AEIOUÉÈÊÀÂÎÏÔÙÛÜaeiouéèêàâîïôùûü".includes(n[0])) return `${arg0_prefix} d'${n}`;
      //Return statement
      return `${arg0_prefix} de ${n}`;
    },

    /**
     * Computes planar shoelace area synchronously on a polygonal GeoJSON object.
     * @alias nicethi_common.geomAreaSync
     */
    geomAreaSync (arg0_geom) {
      if (!arg0_geom || !arg0_geom.coordinates) return 0.0;
      let polyArea = function (rings) {
        if (!rings || rings.length === 0) return 0.0;
        let a = Math.abs(lib.ringSignedArea(rings[0]));
        for (let h = 1; h < rings.length; h++) a -= Math.abs(lib.ringSignedArea(rings[h]));
        return Math.max(0.0, a);
      };
      if (arg0_geom.type === "Polygon") return polyArea(arg0_geom.coordinates);
      if (arg0_geom.type === "MultiPolygon") {
        let tot = 0.0;
        for (let i = 0; i < arg0_geom.coordinates.length; i++) tot += polyArea(arg0_geom.coordinates[i]);
        return tot;
      }
      //Return statement
      return 0.0;
    },

    /**
     * Loads NICETHI country masks excluding MRT/ESH/SDN and metadata.
     * @alias nicethi_common.loadNicethiDomain
     */
    async loadNicethiDomain () {
      let meta = sc.loadJson5(META_PATH);
      let gj = lib.loadJson(path.join(NI_GIS, "ne_10m_nicethi_admin0.geojson"));
      let countries = {};
      let feats = gj.features || [];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let pr = f.properties || {};
        let iso = String(pr.ADM0_A3 || pr.ISO_A3 || "").trim();
        if (iso === "SDS") iso = "SSD";
        if (!iso || EXCLUDED_ISOS.has(iso)) continue;
        let g = await lib.repairGeom(f.geometry);
        if (g) countries[iso] = countries[iso] ? await this.uUnion([countries[iso], g]) : g;
      }
      let ni_union = await this.uUnion(Object.values(countries));

      //Return statement
      return [meta, countries, ni_union];
    },

    /**
     * Loads features from a parsed Harbinger vector plate GeoJSON.
     * @alias nicethi_common.loadPlateFeats
     */
    async loadPlateFeats (arg0_plate_id) {
      let p = path.join(NI_PLATES, arg0_plate_id, `${arg0_plate_id}.geojson`);
      if (!fs.existsSync(p)) return {};
      let gj = lib.loadJson(p);
      let out = {};
      let feats = gj.features || [];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let nm = String((f.properties || {}).name || "").trim();
        if (!nm || !f.geometry) continue;
        let g = await lib.repairGeom(f.geometry);
        if (g && (await lib.approxKm2(g)) >= 5.0) {
          out[nm] = out[nm] ? await this.uUnion([out[nm], g]) : g;
        }
      }

      //Return statement
      return out;
    },

    /**
     * Normalises Latin names for dictionary lookup.
     * @alias nicethi_common.normKey
     */
    normKey (arg0_text) {
      let s = String(arg0_text || "").replace(/\u200e/g, "").replace(/\u200f/g, "").trim();
      s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      s = s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

      //Return statement
      return s;
    },

    /**
     * Parses ISO/OHM date string or year into UF minute timestamp.
     * @alias nicethi_common.parseDateTs
     */
    parseDateTs (arg0_val, arg1_default_yr, arg2_is_end) {
      let def_yr = (arg1_default_yr !== undefined) ? arg1_default_yr : null;
      let is_end = Boolean(arg2_is_end);
      if (arg0_val === undefined || arg0_val === null || String(arg0_val).trim() === "") {
        if (def_yr === null) return null;
        return this.ts(Math.trunc(def_yr), 1, is_end ? 2 : 1);
      }
      let parsed = uf_time.parseDateStr(arg0_val);
      if (!parsed) {
        if (def_yr === null) return null;
        return this.ts(Math.trunc(def_yr), 1, is_end ? 2 : 1);
      }

      //Return statement
      return this.ts(parsed[0], parsed[1], parsed[2]);
    },

    /**
     * Resolves authentic period/native endonym for an ADM1 unit.
     * @alias nicethi_common.resolveAdm1Endonym
     */
    resolveAdm1Endonym (arg0_iso, arg1_name, arg2_meta) {
      let iso = arg0_iso;
      let mp = ((arg2_meta && arg2_meta.modern_adm1_endonyms) ? arg2_meta.modern_adm1_endonyms[iso] : null) || {};
      if (mp[arg1_name]) return mp[arg1_name];
      let nk = this.normKey(arg1_name);
      for (let [k, v] of Object.entries(mp)) {
        if (this.normKey(k) === nk) return v;
      }

      if (iso === "NGA") return (arg1_name.includes("Federal") || arg1_name.includes("Region") || arg1_name.includes("Colony")) ? arg1_name : `${arg1_name} State`;
      if (iso === "GHA") return (arg1_name.includes("Region") || arg1_name.includes("Ashanti") || arg1_name.includes("Trans-Volta")) ? arg1_name : `${arg1_name} Region`;
      if (iso === "GMB") return arg1_name === "Banjul" ? "City of Banjul" : `${arg1_name} Local Government Area`;
      if (iso === "KEN") return arg1_name.includes("Province") ? arg1_name : `Kaunti ya ${arg1_name}`;
      if (iso === "LBR") return arg1_name.includes("County") ? arg1_name : `${arg1_name} County`;
      if (iso === "MWI" || iso === "NAM" || iso === "UGA") return arg1_name.includes("Region") ? arg1_name : `${arg1_name} Region`;
      if (iso === "SLE") return (arg1_name.includes("Area") || arg1_name.includes("Province")) ? arg1_name : `${arg1_name} Province`;
      if (iso === "SYC") return `Distrik ${arg1_name}`;
      if (iso === "ZMB" || iso === "ZWE") return arg1_name.includes("Province") ? arg1_name : `${arg1_name} Province`;

      //Return statement
      return arg1_name;
    },

    /**
     * Returns period/country-appropriate ADM2 endonym with proper elision and native script.
     * @alias nicethi_common.resolveAdm2Endonym
     */
    resolveAdm2Endonym (arg0_iso, arg1_disp, arg2_meta) {
      let d = arg1_disp;
      let iso = arg0_iso;
      if (arg2_meta) {
        let m2 = ((arg2_meta.modern_adm2_endonyms || {})[iso]) || {};
        if (m2[d]) return m2[d];
      }

      let cmr_anglophone = new Set([
        "Boyo", "Bui", "Donga-Mantung", "Mezam", "Momo", "Ngo-Ketunjia",
        "Fako", "Kupe-Manenguba", "Lebialem", "Manyu", "Meme", "Ndian"
      ]);
      let cod_villes = new Set([
        "Bandundu", "Boma", "Bukavu", "Butembo", "Goma", "Kananga", "Kikwit",
        "Kinshasa", "Kisangani", "Kolwezi", "Likasi", "Lubumbashi", "Matadi",
        "Mbandaka", "Mbuji-Mayi", "Zongo"
      ]);

      if (iso === "BEN" || iso === "REU" || iso === "MYT") return this.frenchDe("Commune", d);
      if (iso === "MDG") {
        if (d.includes("Arrondissement")) return d;
        if (d && "AEIOUaeiou".includes(d[0])) return `Distrikan'${d}`;
        return `Distrikan'i ${d}`;
      }
      if (iso === "MLI") return d === "Bamako" ? "District de Bamako" : this.frenchDe("Cercle", d);
      if (iso === "BFA") return this.frenchDe("Province", d);
      if (iso === "CAF" || iso === "GIN" || iso === "TGO") {
        if (d === "Bangui") return "Commune de Bangui";
        if (d === "Conakry") return "Gouvernorat de Conakry";
        if (d === "Lomé Commune") return "Commune de Lomé";
        return this.frenchDe("Préfecture", d);
      }
      if (iso === "CIV") {
        if (d === "Abidjan") return "District Autonome d'Abidjan";
        if (d === "Yamoussoukro") return "District Autonome de Yamoussoukro";
        return this.frenchDe("Département", d);
      }
      if (iso === "CMR") return cmr_anglophone.has(d) ? `${d} Division` : this.frenchDe("Département", d);
      if (iso === "COG") {
        if (["Ngamaba (Brazzaville)", "Loandjili (Pointe-Noire)", "Louvakou (Loubomo)"].includes(d)) return `Arrondissement de ${d}`;
        if (d === "Nkayi") return "Commune de Nkayi";
        return this.frenchDe("District", d);
      }
      if (iso === "COD") {
        if (d.includes("Ville")) return d;
        if (cod_villes.has(d)) return `Ville de ${d}`;
        return this.frenchDe("Territoire", d);
      }
      if (iso === "GAB" || iso === "NER" || iso === "SEN" || iso === "TCD") {
        if (["Libreville", "Dakar", "N'Djaména"].includes(d)) return this.frenchDe("Ville", d);
        return this.frenchDe("Département", d);
      }
      if (iso === "GNB") {
        if (d === "Bissau Autonomous Sector") return "Sector Autónomo de Bissau";
        if (d === "Boé") return "Setor do Boé";
        return `Setor de ${d}`;
      }
      if (iso === "MOZ") return (d.startsWith("Cidade") || d === "Ilha de Moçambique") ? d : `Distrito de ${d}`;
      if (iso === "AGO") return `Município de ${d}`;
      if (iso === "STP" || iso === "GNQ") return `Distrito de ${d}`;
      if (iso === "CPV") return `Freguesia de ${d}`;
      if (iso === "TZA") return `Wilaya ya ${d}`;
      if (iso === "RWA") return `Akarere ka ${d}`;
      if (iso === "BDI") return `Komine ya ${d}`;
      if (iso === "SWZ") return d.startsWith("Inkhundla") ? d : `Inkhundla ${d}`;
      if (iso === "SOM") return `Degmada ${d}`;
      if (iso === "KEN") return d.includes("Constituency") ? d : `${d} Constituency`;

      //Return statement
      return d;
    },

    /**
     * Safely clips `arg0_a` to `arg1_b`.
     * @alias nicethi_common.safeClip
     */
    async safeClip (arg0_a, arg1_b) {
      //Return statement
      return lib.clipGeom(arg0_a, arg1_b);
    },

    /**
     * Safely subtracts `arg1_b` from `arg0_a`.
     * @alias nicethi_common.safeDiff
     */
    async safeDiff (arg0_a, arg1_b) {
      //Return statement
      return lib.diffGeom(arg0_a, arg1_b);
    },

    /**
     * Subdivides all coordinate edges longer than `arg1_max_seg_deg` cleanly.
     * @alias nicethi_common.segmentizeGeom
     */
    segmentizeGeom (arg0_geom, arg1_max_seg_deg) {
      let max_seg = (arg1_max_seg_deg !== undefined) ? arg1_max_seg_deg : 0.15;
      if (!arg0_geom || !arg0_geom.coordinates) return arg0_geom;
      let segRing = function (ring) {
        if (!Array.isArray(ring) || ring.length < 2) return ring;
        let out = [];
        for (let i = 0; i < ring.length - 1; i++) {
          let x0 = ring[i][0];
          let y0 = ring[i][1];
          let x1 = ring[i + 1][0];
          let y1 = ring[i + 1][1];
          out.push([x0, y0]);
          let d = Math.hypot(x1 - x0, y1 - y0);
          if (d > max_seg) {
            let n = Math.ceil(d/max_seg);
            for (let k = 1; k < n; k++) {
              let t = k/n;
              out.push([x0 + t*(x1 - x0), y0 + t*(y1 - y0)]);
            }
          }
        }
        let last = ring[ring.length - 1];
        out.push([last[0], last[1]]);
        return out;
      };
      if (arg0_geom.type === "Polygon") {
        return { coordinates: arg0_geom.coordinates.map(segRing), type: "Polygon" };
      }
      if (arg0_geom.type === "MultiPolygon") {
        return { coordinates: arg0_geom.coordinates.map(function (p) { return p.map(segRing); }), type: "MultiPolygon" };
      }
      //Return statement
      return arg0_geom;
    },

    /**
     * Clips an HGIS vector geometry cleanly to a geographic box.
     * @alias nicethi_common.splitRegion
     */
    async splitRegion (arg0_geom, arg1_xmin, arg2_ymin, arg3_xmax, arg4_ymax) {
      let xmin = (arg1_xmin !== undefined) ? arg1_xmin : -180.0;
      let ymin = (arg2_ymin !== undefined) ? arg2_ymin : -90.0;
      let xmax = (arg3_xmax !== undefined) ? arg3_xmax : 180.0;
      let ymax = (arg4_ymax !== undefined) ? arg4_ymax : 90.0;
      //Return statement
      return this.safeClip(arg0_geom, GeosFramework.makeBox(xmin, ymin, xmax, ymax));
    },

    /**
     * Transforms `[x, y]` vertices of a GeoJSON Polygon/MultiPolygon via `arg1_fn(x, y)`.
     * @alias nicethi_common.transformGeomCoords
     */
    transformGeomCoords (arg0_geom, arg1_fn) {
      if (!arg0_geom || !arg0_geom.coordinates) return arg0_geom;
      let walk = function (c) {
        if (!Array.isArray(c)) return c;
        if (c.length >= 2 && typeof c[0] === "number") return arg1_fn(c[0], c[1]);
        return c.map(walk);
      };
      //Return statement
      return { coordinates: walk(arg0_geom.coordinates), type: arg0_geom.type };
    },

    /**
     * Shorthand wrapper around `uf_time.dateToTs`.
     * @alias nicethi_common.ts
     */
    ts (arg0_y, arg1_m, arg2_d) {
      let m = (arg1_m !== undefined) ? arg1_m : 1;
      let d = (arg2_d !== undefined) ? arg2_d : 1;
      //Return statement
      return uf_time.dateToTs(Math.trunc(arg0_y), Math.trunc(m), Math.trunc(d));
    },

    /**
     * Repairs and unions an array of GeoJSON geometries safely.
     * @alias nicethi_common.uUnion
     */
    async uUnion (arg0_geoms) {
      //Return statement
      return lib.uGeoms(arg0_geoms);
    },

    /**
     * Computes Voronoi polygon cells for `arg0_points` (`[x, y][]`) clipped to `arg1_envelope_box`.
     * @alias nicethi_common.voronoiDiagram
     */
    async voronoiDiagram (arg0_points, arg1_envelope_box) {
      if (!arg0_points || arg0_points.length === 0) return [];
      let { geos, helpers } = await GeosFramework.initGeos();
      let mp_ptr = 0;
      let env_ptr = 0;
      let vd_ptr = 0;
      try {
        mp_ptr = helpers.geojsonToGeosGeom({ coordinates: arg0_points, type: "MultiPoint" }, geos);
        env_ptr = arg1_envelope_box ? helpers.geojsonToGeosGeom(arg1_envelope_box, geos) : 0;
        vd_ptr = geos.GEOSVoronoiDiagram(mp_ptr, env_ptr, 0.0, 0);
        if (!vd_ptr || geos.GEOSisEmpty(vd_ptr)) return [];
        let gj = helpers.geosGeomToGeojson(vd_ptr, geos);
        if (!gj) return [];
        if (gj.type === "GeometryCollection") return gj.geometries || [];
        if (gj.type === "Polygon") return [gj];
        if (gj.type === "MultiPolygon") return gj.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; });
        //Return statement
        return [];
      } catch (e) {
        return [];
      } finally {
        if (vd_ptr) geos.GEOSGeom_destroy(vd_ptr);
        if (env_ptr) geos.GEOSGeom_destroy(env_ptr);
        if (mp_ptr) geos.GEOSGeom_destroy(mp_ptr);
      }
    }
  };

  module.exports = nicethi_common;
}
