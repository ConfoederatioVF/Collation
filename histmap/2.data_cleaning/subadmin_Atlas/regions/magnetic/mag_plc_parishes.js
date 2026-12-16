//Import libraries
let path = require("node:path");

let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

//Initialise constants
let PAR_META_PATH = path.resolve(__dirname, "../../config/regions/plc_16c_parish_metadata.json5");

//Initialise functions
{
  let mag_plc_parishes = {
    /**
     * Builds historical 16th-century Crown parish items from `ihpan_ahp_16c_parishes.geojson`,
     * reversing the upstream `geonode:parafie10` homonymous-name dissolution strictly via primary
     * archival parish seats (`ihpan_ahp_16c_settlements_master.xlsx`), contemporaneous 16th-century
     * powiat/voivodeship vector boundaries (`ihpan_ahp_16c_powiaty.geojson`,
     * `ihpan_ahp_16c_voivodeships.geojson`), and exact topological adjacency.
     * @alias magnetic.mag_plc_parishes.buildPlc16cParishItems
     *
     * @param {Object} arg0_meta
     *
     * @returns {Promise<Array<Array>>} Array of `[geom, name, endonym, is_island]` tuples.
     */
    async buildPlc16cParishItems (arg0_meta) {
      //Convert from parameters
      let meta = arg0_meta || {};

      //Declare local instance variables.
      let admin_ctx = null;
      let items = [];
      let par_feats = mc.loadJsonFeatures("scraped_plc_baltics/ihpan_ahp_16c_parishes.geojson");
      let par_meta = sc.loadJson5(PAR_META_PATH);
      let pk = null;
      let reassigned_parts = new Map();
      let sett_ctx = null;
      let stats = {
        de_dissolved_groups: 0,
        input_features: par_feats.length,
        output_parishes: 0,
        reassigned_parts: 0,
        retained_exclave_parishes: 0
      };

      //Guard clauses
      if (par_feats.length === 0) return [];
      pk = Object.keys(par_feats[0].properties || {}).find((arg0_k) => {
        let kl = arg0_k.toLowerCase();
        return kl.indexOf("par") !== -1 || kl.indexOf("naz") !== -1 || kl.indexOf("name") !== -1;
      });
      if (!pk) return [];

      //Function body
      admin_ctx = await this.loadHistoricalAdminContext();
      sett_ctx = this.loadSettlementGazetteer();

      try {
        let feat_by_name = new Map();
        let raw_entries = [];
        for (let i = 0; i < par_feats.length; i++) {
          let ft = par_feats[i];
          let nm = mc.cleanName((ft.properties && ft.properties[pk]) || "");
          if (!nm || !ft.geometry) continue;
          let g = await lib.repairGeom(ft.geometry);
          if (!g) continue;
          let polys = (g.type === "Polygon") ? [g.coordinates] : (g.type === "MultiPolygon" ? g.coordinates : []);
          if (polys.length === 0) continue;
          let entry = {
            g_id: mc.cleanName((ft.properties && ft.properties.g_id) || ""),
            geom: g,
            name: nm,
            polys: polys
          };
          raw_entries.push(entry);
          feat_by_name.set(nm.toLowerCase(), entry);
        }

        //Pre-pass: repair mis-attributed disconnected parts (e.g. Boćki[1] touching Bielsk with 100% Bielsk settlements)
        for (let i = 0; i < raw_entries.length; i++) {
          let ent = raw_entries[i];
          if (ent.polys.length <= 1) continue;
          let keep_polys = [];
          let part_geoms = [];
          for (let x = 0; x < ent.polys.length; x++) {
            part_geoms.push({ coordinates: ent.polys[x], type: "Polygon" });
          }

          for (let x = 0; x < ent.polys.length; x++) {
            let pg = part_geoms[x];
            let cands = this.querySettlementsInPolygon(sett_ctx, pg);
            let reassigned = false;
            if (cands.length >= 2) {
              let par_counts = new Map();
              for (let z = 0; z < cands.length; z++) {
                if (cands[z].par) par_counts.set(cands[z].par, (par_counts.get(cands[z].par) || 0) + 1);
              }
              if (par_counts.size === 1) {
                let only_par = Array.from(par_counts.keys())[0];
                let target_ent = feat_by_name.get(only_par.toLowerCase());
                if (target_ent && target_ent !== ent && !this.isParishNameVariant(ent.name, only_par)) {
                  let touches_own = false;
                  for (let y = 0; y < part_geoms.length; y++) {
                    if (y !== x && (await GeosFramework.intersects(pg, part_geoms[y]))) {
                      touches_own = true;
                      break;
                    }
                  }
                  if (!touches_own && (await GeosFramework.intersects(pg, target_ent.geom))) {
                    let tk = target_ent.name.toLowerCase();
                    if (!reassigned_parts.has(tk)) reassigned_parts.set(tk, []);
                    reassigned_parts.get(tk).push(ent.polys[x]);
                    stats.reassigned_parts += 1;
                    reassigned = true;
                  }
                }
              }
            }
            if (!reassigned) keep_polys.push(ent.polys[x]);
          }
          ent.polys = keep_polys;
        }

        //Attach any reassigned parts into their rightful contiguous parish feature
        for (let i = 0; i < raw_entries.length; i++) {
          let ent = raw_entries[i];
          let extras = reassigned_parts.get(ent.name.toLowerCase());
          if (extras && extras.length > 0) {
            let union_list = [];
            for (let x = 0; x < ent.polys.length; x++) union_list.push({ coordinates: ent.polys[x], type: "Polygon" });
            for (let x = 0; x < extras.length; x++) union_list.push({ coordinates: extras[x], type: "Polygon" });
            let ug = await mc.unionGeoms(union_list);
            if (ug) {
              ent.geom = ug;
              ent.polys = (ug.type === "Polygon") ? [ug.coordinates] : (ug.type === "MultiPolygon" ? ug.coordinates : []);
            }
          }
        }

        //De-dissolve each feature into its authentic 16th-century parishes
        for (let i = 0; i < raw_entries.length; i++) {
          let ent = raw_entries[i];
          if (ent.polys.length === 0) continue;

          if (ent.polys.length === 1) {
            let single_g = { coordinates: ent.polys[0], type: "Polygon" };
            items.push([single_g, ent.name, ent.name, false]);
            stats.output_parishes += 1;
            continue;
          }

          let split_groups = await this.partitionMultiPolygonByArchive(ent, admin_ctx, sett_ctx);
          if (split_groups.length === 0) continue;

          if (split_groups.length === 1) {
            let g_one = await mc.unionGeoms(split_groups[0].parts.map((arg0_p) => arg0_p.geom));
            if (g_one) {
              items.push([g_one, ent.name, ent.name, false]);
              stats.output_parishes += 1;
              if (split_groups[0].parts.length > 1) stats.retained_exclave_parishes += 1;
            }
            continue;
          }

          stats.de_dissolved_groups += 1;
          let labels = this.buildDisambiguatedLabels(ent.name, split_groups, meta, par_meta);
          for (let x = 0; x < split_groups.length; x++) {
            let grp = split_groups[x];
            let g_grp = await mc.unionGeoms(grp.parts.map((arg0_p) => arg0_p.geom));
            if (!g_grp) continue;
            let [en_nm, endo_nm] = labels[x];
            items.push([g_grp, en_nm, endo_nm, false]);
            stats.output_parishes += 1;
            if (grp.parts.length > 1) stats.retained_exclave_parishes += 1;
          }
        }

        console.log(
          `  [plc_16c_parishes] De-dissolved ${stats.input_features} raw features -> ${stats.output_parishes} historical parishes ` +
          `(${stats.de_dissolved_groups} homonymous groups split, ${stats.retained_exclave_parishes} genuine exclave parishes kept, ` +
          `${stats.reassigned_parts} mis-attributed part(s) repaired)`
        );
      } finally {
        this.destroyAdminContext(admin_ctx);
      }

      //Return statement
      return items;
    },

    /**
     * Generates historically grounded English and Polish endonym disambiguators for split homonymous parishes.
     * @alias magnetic.mag_plc_parishes.buildDisambiguatedLabels
     *
     * @param {string} arg0_base_name
     * @param {Array<Object>} arg1_groups
     * @param {Object} arg2_meta
     * @param {Object} arg3_par_meta
     *
     * @returns {Array<Array<string>>}
     */
    buildDisambiguatedLabels (arg0_base_name, arg1_groups, arg2_meta, arg3_par_meta) {
      //Convert from parameters
      let base_name = arg0_base_name;
      let groups = arg1_groups || [];
      let meta = arg2_meta || {};
      let par_meta = arg3_par_meta || {};

      //Declare local instance variables.
      let labels = [];
      let pow_counts = new Map();
      let pow_en_map = par_meta.powiat_en || {};
      let same_pow_map = par_meta.same_powiat_seat_labels || {};
      let woj_en_map = Object.assign({}, meta.plc_english_voivodeships || {}, {
        "mazowieckie": "Masovia",
        "pomorskie": "Pomerania",
        "ruskie": "Ruthenia",
        "śląskie": "Silesia"
      });
      let woj_pow_counts = new Map();
      let woj_pow_en_map = par_meta.woj_pow_en || {};

      for (let i = 0; i < groups.length; i++) {
        let pk = (groups[i].pow || "").toLowerCase();
        let wpk = `${(groups[i].woj || "").toLowerCase()}|${pk}`;
        pow_counts.set(pk, (pow_counts.get(pk) || 0) + 1);
        woj_pow_counts.set(wpk, (woj_pow_counts.get(wpk) || 0) + 1);
      }

      for (let i = 0; i < groups.length; i++) {
        let grp = groups[i];
        let pow_raw = grp.pow || "";
        let pow_low = pow_raw.toLowerCase();
        let woj_raw = grp.woj || "";
        let woj_low = woj_raw.toLowerCase();
        let wpk = `${woj_low}|${pow_low}`;

        //Check explicit intra-powiat archival seat label first when >=2 parishes share the exact same (woj, pow)
        let explicit_hit = null;
        if ((woj_pow_counts.get(wpk) || 0) > 1) {
          for (let x = 0; x < grp.seat_ids.length; x++) {
            if (same_pow_map[grp.seat_ids[x]]) {
              explicit_hit = same_pow_map[grp.seat_ids[x]];
              break;
            }
          }
          if (!explicit_hit && grp.dom_par && /\btown\b/i.test(grp.dom_par)) {
            explicit_hit = [`${base_name} (Town)`, `${base_name} (miasto)`];
          }
          if (!explicit_hit && grp.all_ids && grp.all_ids.length > 0) {
            for (let x = 0; x < grp.all_ids.length; x++) {
              if (same_pow_map[grp.all_ids[x]]) {
                explicit_hit = same_pow_map[grp.all_ids[x]];
                break;
              }
            }
          }
        }

        if (explicit_hit) {
          labels.push(explicit_hit);
          continue;
        }

        //Distinct voivodeship disambiguation when two counties share the same Polish adjective (e.g. bielski)
        if (woj_pow_en_map[wpk]) {
          let [wp_en, wp_pl] = woj_pow_en_map[wpk];
          labels.push([`${base_name} (${wp_en})`, `${base_name} (${wp_pl})`]);
          continue;
        }

        if (pow_raw) {
          let non_pow_land = (
            pow_low.startsWith("ziemia ")
            || pow_low.startsWith("księstwo ")
            || pow_low === "silesia"
            || pow_low === "śląsk"
            || pow_low === "prusy książęce"
            || pow_low === "brandenburgia"
          );
          let en_pow = pow_en_map[pow_low] || (pow_raw.charAt(0).toUpperCase() + pow_raw.slice(1));
          let endo_pow = non_pow_land ? (pow_low === "silesia" ? "Śląsk" : pow_raw) : `pow. ${pow_raw}`;
          if (en_pow.toLowerCase() === base_name.toLowerCase() && woj_raw) {
            let en_woj = woj_en_map[woj_low] || (woj_raw.charAt(0).toUpperCase() + woj_raw.slice(1));
            labels.push([`${base_name} (${en_woj})`, `${base_name} (${endo_pow})`]);
          } else if ((pow_counts.get(pow_low) || 0) > 1 && woj_raw) {
            let en_woj = woj_en_map[woj_low] || (woj_raw.charAt(0).toUpperCase() + woj_raw.slice(1));
            labels.push([`${base_name} (${en_pow}, ${en_woj})`, `${base_name} (${endo_pow}, woj. ${woj_raw})`]);
          } else {
            labels.push([`${base_name} (${en_pow})`, `${base_name} (${endo_pow})`]);
          }
        } else if (woj_raw) {
          let en_woj = woj_en_map[woj_low] || (woj_raw.charAt(0).toUpperCase() + woj_raw.slice(1));
          labels.push([`${base_name} (${en_woj})`, `${base_name} (${woj_raw})`]);
        } else {
          labels.push([base_name, base_name]);
        }
      }

      //Return statement
      return labels;
    },

    /**
     * Releases GEOS prepared geometry handles held in the historical admin context.
     * @alias magnetic.mag_plc_parishes.destroyAdminContext
     *
     * @param {Object|null} arg0_ctx
     */
    destroyAdminContext (arg0_ctx) {
      if (!arg0_ctx) return;
      for (let i = 0; i < (arg0_ctx.pow_list || []).length; i++) {
        if (arg0_ctx.pow_list[i].prep) arg0_ctx.pow_list[i].prep.destroy();
      }
      for (let i = 0; i < (arg0_ctx.woj_list || []).length; i++) {
        if (arg0_ctx.woj_list[i].prep) arg0_ctx.woj_list[i].prep.destroy();
      }
    },

    /**
     * Finds the dominant contemporaneous 16th-century voivodeship and powiat containing `arg1_geom`.
     * @alias magnetic.mag_plc_parishes.findHistoricalAdmin
     *
     * @param {Object} arg0_admin_ctx
     * @param {Object} arg1_geom
     *
     * @returns {Promise<{ pow: string|null, woj: string|null }>}
     */
    async findHistoricalAdmin (arg0_admin_ctx, arg1_geom) {
      //Convert from parameters
      let ctx = arg0_admin_ctx;
      let geom = arg1_geom;

      //Declare local instance variables.
      let bb = GeosFramework.bounds(geom);
      let best_pow = null;
      let best_pow_area = 0.0;
      let best_woj = null;
      let best_woj_area = 0.0;

      //Guard clauses
      if (!bb) return { pow: null, woj: null };

      //Function body
      let w_hits = ctx.woj_tree.search(bb[0], bb[1], bb[2], bb[3]);
      for (let i = 0; i < w_hits.length; i++) {
        let item = ctx.woj_list[w_hits[i]];
        if (!item.prep.intersects(geom)) continue;
        let inter = await GeosFramework.intersection(geom, item.geom);
        if (!inter) continue;
        let a = await GeosFramework.area(inter);
        if (a > best_woj_area) {
          best_woj_area = a;
          best_woj = item.name;
        }
      }

      let p_hits = ctx.pow_tree.search(bb[0], bb[1], bb[2], bb[3]);
      for (let i = 0; i < p_hits.length; i++) {
        let item = ctx.pow_list[p_hits[i]];
        if (best_woj && item.woj && item.woj !== best_woj) continue;
        if (!item.prep.intersects(geom)) continue;
        let inter = await GeosFramework.intersection(geom, item.geom);
        if (!inter) continue;
        let a = await GeosFramework.area(inter);
        if (a > best_pow_area) {
          best_pow_area = a;
          best_pow = item.name;
        }
      }

      //Return statement
      return { pow: best_pow, woj: best_woj };
    },

    /**
     * Checks whether two 16th-century Polish/German parish orthographies denote the same parish name.
     * @alias magnetic.mag_plc_parishes.isParishNameVariant
     *
     * @param {string} arg0_name_a
     * @param {string} arg1_name_b
     *
     * @returns {boolean}
     */
    isParishNameVariant (arg0_name_a, arg1_name_b) {
      //Convert from parameters
      let a = this.normaliseToken(arg0_name_a);
      let b = this.normaliseToken(arg1_name_b);

      //Guard clauses
      if (!a || !b) return false;

      //Function body
      if (a === b || b.indexOf(a) !== -1 || a.indexOf(b) !== -1) return true;
      let aw = a.split(" ")[0];
      let bw = b.split(" ")[0];
      if (aw.length >= 4 && bw.length >= 4) {
        if (b.indexOf(aw.slice(0, aw.length - 1)) !== -1 || a.indexOf(bw.slice(0, bw.length - 1)) !== -1) {
          //Return statement
          return true;
        }
      }

      //Return statement
      return false;
    },

    /**
     * Loads contemporaneous 16th-century Crown voivodeship and powiat polygons keyed by `woj|pow`.
     * @alias magnetic.mag_plc_parishes.loadHistoricalAdminContext
     *
     * @returns {Promise<Object>}
     */
    async loadHistoricalAdminContext () {
      //Declare local instance variables.
      let pow_boxes = [];
      let pow_feats = mc.loadJsonFeatures("scraped_plc_baltics/ihpan_ahp_16c_powiaty.geojson");
      let pow_list = [];
      let woj_boxes = [];
      let woj_feats = mc.loadJsonFeatures("scraped_plc_baltics/ihpan_ahp_16c_voivodeships.geojson");
      let woj_list = [];

      //Function body
      for (let i = 0; i < woj_feats.length; i++) {
        let nm = mc.cleanName((woj_feats[i].properties && woj_feats[i].properties.woj_p) || "");
        if (!nm || !woj_feats[i].geometry) continue;
        let g = await GeosFramework.repairPolygonal(woj_feats[i].geometry);
        if (!g) continue;
        let bb = GeosFramework.bounds(g);
        let prep = await GeosFramework.createPrepared(g);
        if (!bb || !prep) continue;
        woj_list.push({ bb: bb, geom: g, name: nm, prep: prep });
        woj_boxes.push(bb);
      }
      let woj_tree = GeosFramework.buildSpatialIndex(woj_boxes);

      //Split powiat MultiPolygons into parts matched to their voivodeship so stray mislabelled fragments cannot cross voivodeships
      let pow_by_key = new Map();
      for (let i = 0; i < pow_feats.length; i++) {
        let nm = mc.cleanName((pow_feats[i].properties && pow_feats[i].properties.powiat_p) || "");
        if (!nm || !pow_feats[i].geometry) continue;
        let g = await GeosFramework.repairPolygonal(pow_feats[i].geometry);
        if (!g) continue;
        let polys = (g.type === "Polygon") ? [g.coordinates] : (g.type === "MultiPolygon" ? g.coordinates : []);
        for (let x = 0; x < polys.length; x++) {
          let pg = { coordinates: polys[x], type: "Polygon" };
          let pbb = GeosFramework.bounds(pg);
          if (!pbb) continue;
          let best_w = "";
          let best_a = 0.0;
          let w_hits = woj_tree.search(pbb[0], pbb[1], pbb[2], pbb[3]);
          for (let z = 0; z < w_hits.length; z++) {
            let w_item = woj_list[w_hits[z]];
            if (!w_item.prep.intersects(pg)) continue;
            let inter = await GeosFramework.intersection(pg, w_item.geom);
            if (!inter) continue;
            let a = await GeosFramework.area(inter);
            if (a > best_a) {
              best_a = a;
              best_w = w_item.name;
            }
          }
          //Ignore stray Podlasie fragment mislabelled "malborski" outside Malbork Voivodeship
          if (nm.toLowerCase() === "malborski" && best_w && best_w.toLowerCase() !== "malborskie") continue;
          let pk = `${best_w}|${nm}`;
          if (!pow_by_key.has(pk)) pow_by_key.set(pk, { geoms: [], name: nm, woj: best_w });
          pow_by_key.get(pk).geoms.push(pg);
        }
      }

      for (let [pk, entry] of pow_by_key.entries()) {
        let ug = await mc.unionGeoms(entry.geoms);
        if (!ug) continue;
        let bb = GeosFramework.bounds(ug);
        let prep = await GeosFramework.createPrepared(ug);
        if (!bb || !prep) continue;
        pow_list.push({ bb: bb, geom: ug, key: pk, name: entry.name, prep: prep, woj: entry.woj });
        pow_boxes.push(bb);
      }
      let pow_tree = GeosFramework.buildSpatialIndex(pow_boxes);

      //Return statement
      return {
        pow_list: pow_list,
        pow_tree: pow_tree,
        woj_list: woj_list,
        woj_tree: woj_tree
      };
    },

    /**
     * Loads geolocated 16th-century Crown settlements and parish seats from
     * `ihpan_ahp_16c_settlements_master.xlsx` into a spatial index.
     * @alias magnetic.mag_plc_parishes.loadSettlementGazetteer
     *
     * @returns {Object}
     */
    loadSettlementGazetteer () {
      //Declare local instance variables.
      let boxes = [];
      let fp = mc.findRawFile("scraped_plc_baltics/ihpan_ahp_16c_settlements_master.xlsx");
      let rows = [];
      let setts = [];
      let sheets = null;

      //Guard clauses
      if (!fp) return { setts: [], tree: GeosFramework.buildSpatialIndex([]) };

      //Function body
      sheets = lib.readExcelSheets(fp);
      let first_key = Object.keys(sheets)[0];
      rows = first_key ? sheets[first_key] : [];

      for (let i = 0; i < rows.length; i++) {
        let r = rows[i];
        let lon = Number(r.lon);
        let lat = Number(r.lat);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        let siedz = String(r.siedziba_parafii || "").trim();
        let fck = String(r.funkcje_centralne_koscielne || "").trim().toLowerCase();
        let is_seat = (siedz === "1" || fck.indexOf("parafia") !== -1);
        setts.push({
          id: String(r.id_miejscowosci || "").trim(),
          is_seat: is_seat,
          lat: lat,
          lon: lon,
          n16: String(r.nazwa_16w || "").trim(),
          par: String(r.parafia || "").trim(),
          pow: String(r.powiat_p || "").trim(),
          woj: String(r.woj_p || "").trim(),
          wsp: String(r.nazwa_wspolczesna || r.nazwa_slownikowa || "").trim()
        });
        boxes.push([lon, lat, lon, lat]);
      }

      //Return statement
      return {
        setts: setts,
        tree: GeosFramework.buildSpatialIndex(boxes)
      };
    },

    /**
     * Strips diacritics and punctuation for orthography comparison.
     * @alias magnetic.mag_plc_parishes.normaliseToken
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    normaliseToken (arg0_str) {
      //Return statement
      return String(arg0_str || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    },

    /**
     * Partitions a MultiPolygon feature into authentic 16th-century parish components using
     * archival parish seats, distinct parish attestations, 16th-century powiat/voivodeship
     * membership, and exact topological polygon/border adjacency.
     * @alias magnetic.mag_plc_parishes.partitionMultiPolygonByArchive
     *
     * @param {Object} arg0_entry
     * @param {Object} arg1_admin_ctx
     * @param {Object} arg2_sett_ctx
     *
     * @returns {Promise<Array<Object>>}
     */
    async partitionMultiPolygonByArchive (arg0_entry, arg1_admin_ctx, arg2_sett_ctx) {
      //Convert from parameters
      let admin_ctx = arg1_admin_ctx;
      let entry = arg0_entry;
      let sett_ctx = arg2_sett_ctx;

      //Declare local instance variables.
      let parts = [];

      //Function body
      for (let i = 0; i < entry.polys.length; i++) {
        let raw_pg = { coordinates: entry.polys[i], type: "Polygon" };
        let pg = await GeosFramework.repairPolygonal(raw_pg);
        if (!pg) continue;
        let km2 = await approxKm2(pg);
        if (km2 < 0.02) continue;

        let cands = this.querySettlementsInPolygon(sett_ctx, pg);
        let entry_name_low = entry.name.toLowerCase();
        let par_counts = new Map();
        let pow_counts = new Map();
        let seats = [];
        let woj_counts = new Map();
        for (let x = 0; x < cands.length; x++) {
          let s = cands[x];
          let is_named_seat = (
            s.n16
            && s.n16.toLowerCase() === entry_name_low
            && (!s.par || this.isParishNameVariant(entry.name, s.par))
          );
          if (s.is_seat || is_named_seat) seats.push(s);
          if (s.par) par_counts.set(s.par, (par_counts.get(s.par) || 0) + 1);
          if (s.pow) pow_counts.set(s.pow, (pow_counts.get(s.pow) || 0) + 1);
          if (s.woj) woj_counts.set(s.woj, (woj_counts.get(s.woj) || 0) + 1);
        }

        let topKey = (arg0_map) => {
          let best_k = null;
          let best_v = 0;
          for (let [k, v] of arg0_map.entries()) {
            if (v > best_v) { best_v = v; best_k = k; }
          }
          return best_k;
        };

        let dom_par = topKey(par_counts);
        let sett_pow = topKey(pow_counts);
        let sett_woj = topKey(woj_counts);
        let adm = await this.findHistoricalAdmin(admin_ctx, pg);
        let pow = adm.pow || sett_pow;
        let woj = adm.woj || sett_woj;

        parts.push({
          all_ids: cands.map((arg0_s) => arg0_s.id).filter(Boolean),
          area_km2: km2,
          bb: GeosFramework.bounds(pg),
          dom_par: dom_par,
          geom: pg,
          has_seat: seats.length > 0,
          pow: pow,
          pow_key: `${woj || ""}|${pow || ""}`,
          seat_ids: seats.map((arg0_s) => arg0_s.id).filter(Boolean),
          woj: woj
        });
      }

      if (parts.length <= 1) {
        if (parts.length === 0) return [];
        //Return statement
        return [{
          all_ids: parts[0].all_ids,
          dom_par: parts[0].dom_par,
          parts: parts,
          pow: parts[0].pow,
          seat_ids: parts[0].seat_ids,
          woj: parts[0].woj
        }];
      }

      //Exact topological adjacency among parts of this MultiPolygon
      let touches = new Array(parts.length);
      for (let i = 0; i < parts.length; i++) touches[i] = new Set();
      for (let i = 0; i < parts.length; i++) {
        for (let x = i + 1; x < parts.length; x++) {
          if (await GeosFramework.intersects(parts[i].geom, parts[x].geom)) {
            touches[i].add(x);
            touches[x].add(i);
          }
        }
      }

      //Step 1: Identify archival parish cores
      let is_core = new Array(parts.length).fill(false);
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].has_seat) is_core[i] = true;
      }

      //Any historical (woj, pow) holding parts with no seat and not topologically touching an existing core gets its own parish core
      let by_pow_key = new Map();
      for (let i = 0; i < parts.length; i++) {
        if (!by_pow_key.has(parts[i].pow_key)) by_pow_key.set(parts[i].pow_key, []);
        by_pow_key.get(parts[i].pow_key).push(i);
      }
      for (let [, idxs] of by_pow_key.entries()) {
        if (idxs.some((arg0_i) => is_core[arg0_i])) continue;
        let any_touches_core = idxs.some((arg0_i) => Array.from(touches[arg0_i]).some((arg0_j) => is_core[arg0_j]));
        if (!any_touches_core) {
          let sorted_idxs = idxs.slice().sort((arg0_a, arg1_b) => parts[arg1_b].area_km2 - parts[arg0_a].area_km2);
          is_core[sorted_idxs[0]] = true;
        }
      }

      //Step 2: Attach genuine local exclaves to their parent parish core (only via direct touching or same historical powiat)
      let groups = new Map();
      for (let i = 0; i < parts.length; i++) {
        if (is_core[i]) groups.set(i, [i]);
      }

      for (let i = 0; i < parts.length; i++) {
        if (is_core[i]) continue;
        let touch_cores = Array.from(touches[i]).filter((arg0_j) => is_core[arg0_j]);
        if (touch_cores.length > 0) {
          groups.get(touch_cores[0]).push(i);
          continue;
        }
        let same_pow_cores = Array.from(groups.keys()).filter((arg0_c) => parts[arg0_c].pow_key === parts[i].pow_key);
        if (same_pow_cores.length === 1) {
          groups.get(same_pow_cores[0]).push(i);
          continue;
        }
        groups.set(i, [i]);
      }

      let out_groups = [];
      let core_keys = Array.from(groups.keys()).sort((arg0_a, arg1_b) => arg0_a - arg1_b);
      for (let i = 0; i < core_keys.length; i++) {
        let cid = core_keys[i];
        let member_idxs = groups.get(cid);
        let member_parts = member_idxs.map((arg0_idx) => parts[arg0_idx]);
        let core_p = parts[cid];
        let seat_ids = [];
        let all_ids = [];
        for (let x = 0; x < member_parts.length; x++) {
          for (let z = 0; z < member_parts[x].seat_ids.length; z++) seat_ids.push(member_parts[x].seat_ids[z]);
          for (let z = 0; z < member_parts[x].all_ids.length; z++) all_ids.push(member_parts[x].all_ids[z]);
        }
        out_groups.push({
          all_ids: all_ids,
          dom_par: core_p.dom_par,
          parts: member_parts,
          pow: core_p.pow,
          seat_ids: seat_ids,
          woj: core_p.woj
        });
      }

      //Return statement
      return out_groups;
    },

    /**
     * Returns all geolocated 16th-century settlements strictly contained within `arg1_geom`.
     * @alias magnetic.mag_plc_parishes.querySettlementsInPolygon
     *
     * @param {Object} arg0_sett_ctx
     * @param {Object} arg1_geom
     *
     * @returns {Array<Object>}
     */
    querySettlementsInPolygon (arg0_sett_ctx, arg1_geom) {
      //Convert from parameters
      let geom = arg1_geom;
      let sett_ctx = arg0_sett_ctx;

      //Declare local instance variables.
      let bb = GeosFramework.bounds(geom);
      let hits = [];
      let out = [];

      //Guard clauses
      if (!bb || !sett_ctx || sett_ctx.setts.length === 0) return [];

      //Function body
      hits = sett_ctx.tree.search(bb[0], bb[1], bb[2], bb[3]);
      for (let i = 0; i < hits.length; i++) {
        let s = sett_ctx.setts[hits[i]];
        if (lib.pointInGeojson(s.lon, s.lat, geom)) out.push(s);
      }

      //Return statement
      return out;
    }
  };

  module.exports = mag_plc_parishes;
}
