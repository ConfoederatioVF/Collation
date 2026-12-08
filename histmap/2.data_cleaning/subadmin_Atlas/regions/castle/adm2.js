//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  CASTLE_CENSUS,
  GLOBAL_ADM2,
  repairDiff,
  repairInter,
  repairUnion,
  resolveOhmJpName,
  romanizeHangul,
  toAsciiLatin
} = require("./helpers.js");

//Initialise functions
{
  let getCleanCellText = function (arg0_$, arg1_el) {
    let raw = arg0_$(arg1_el).html() || "";
    let stripped = raw.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, "\"").replace(/&#39;/gi, "'");
    //Return statement
    return stripped.replace(/\s+/g, " ").trim();
  };

  /**
   * Constructs Tier-1 pre-1945 OHM and post-1945 MLIT/geoBoundaries ADM2 entities.
   * @alias castle.adm2.buildAdm2Entities
   *
   * @param {Object} arg0_data
   * @param {Object} arg1_meta
   * @param {Array<Object>} arg2_kr_entities
   * @param {Object} arg3_masks
   * @param {Object} arg4_kj_map
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildAdm2Entities = async function (arg0_data, arg1_meta, arg2_kr_entities, arg3_masks, arg4_kj_map) {
    //Convert from parameters
    let data = arg0_data;
    let kj_map = arg4_kj_map || {};
    let masks = arg3_masks || {};
    let meta = arg1_meta;

    //Declare local instance variables
    let entities = [];
    let jp_land = data.jp_land;
    let kr_adm1 = data.kr_adm1;
    let kr_land = data.kr_land;
    let ohm = data.ohm;
    let ohm_adm23 = data.ohm_adm23 || [];
    let srcs = meta.sources;
    let t_end_max = lib.ts(2026, 1, 2);
    let t_post45_0 = lib.ts(1945, 9, 2);

    let cp_html = fs.readFileSync(path.join(CASTLE_CENSUS, "citypop_japan_admin.html"), "utf8");
    let $ = lib.loadHtml(cp_html);
    let cp_rows = {};
    let tr_list = $("table").first().find("tr").slice(1);
    tr_list.each(function (arg0_idx, arg1_tr) {
      let tds = [];
      $(arg1_tr).find("th, td").each(function (arg0_ci, arg1_td) {
        tds.push(getCleanCellText($, arg1_td));
      });
      if (tds.length >= 10) {
        let st = tds[1];
        if (st.includes("City") || st.includes("District") || st.includes("Subprefecture") || st.includes("Special Wards")) {
          if (!cp_rows[tds[2]]) cp_rows[tds[2]] = [];
          cp_rows[tds[2]].push([toAsciiLatin(tds[0]), st]);
        }
      }
    });

    let n03_path = path.join(GLOBAL_ADM2, "mlit_JPN_N03_2021_designated_city.geojson");
    let n03_fts = lib.loadJson(n03_path).features || [];

    let nt_jis = new Set(meta.jp_northern_territories_jis || []);
    let kanji_to_pref = {};
    for (let [k, v] of Object.entries(meta.jp_prefecture_kanji)) {
      kanji_to_pref[v] = toAsciiLatin(k);
    }
    let subpref_map = meta.jp_adm2_subprefectures || {};
    let cp_aliases = meta.jp_adm2_citypop_aliases || {};

    let adm2_buckets = {};
    for (let i = 0; i < n03_fts.length; i++) {
      let ft = n03_fts[i];
      let p = ft.properties || {};
      let jis5 = String(p.N03_007 || "").trim();
      if (!jis5 || nt_jis.has(jis5) || !ft.geometry) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      let pref = String(p.N03_001 || "").trim();
      let sub = String(p.N03_002 || "").trim();
      let gc = String(p.N03_003 || "").trim();
      let muni = String(p.N03_004 || "").trim();
      let adm2_unit;
      if (pref === "東京都" && muni.endsWith("区")) adm2_unit = "特別区部";
      else if (pref === "北海道" && !(gc.endsWith("市") || muni.endsWith("市"))) adm2_unit = sub;
      else if (gc) adm2_unit = gc;
      else if (sub) adm2_unit = muni.endsWith("市") ? muni : sub;
      else adm2_unit = muni;

      let key_str = `${pref}\u0000${adm2_unit}`;
      if (!adm2_buckets[key_str]) adm2_buckets[key_str] = { geoms: [], pref_kj: pref, unit_kj: adm2_unit };
      adm2_buckets[key_str].geoms.push(g);
    }

    let bucket_keys = Object.keys(adm2_buckets).sort();
    let jp_adm2_drafts = [];
    for (let idx = 0; idx < bucket_keys.length; idx++) {
      let b_obj = adm2_buckets[bucket_keys[idx]];
      let pref_kj = b_obj.pref_kj;
      let unit_kj = b_obj.unit_kj;
      let g_merged = await repairUnion(b_obj.geoms);
      if (!g_merged) continue;
      let pref_en = kanji_to_pref[pref_kj] || pref_kj;
      let lookup_kj = cp_aliases[unit_kj] || unit_kj;
      let base_nm;
      if (unit_kj === "特別区部") {
        base_nm = "Tokyo Special Wards Area";
      } else if (subpref_map[unit_kj] !== undefined) {
        base_nm = subpref_map[unit_kj];
      } else if (cp_rows[lookup_kj] !== undefined) {
        let [nm_raw, st_raw] = cp_rows[lookup_kj][0];
        if (st_raw.includes("City")) base_nm = nm_raw.endsWith("City") ? nm_raw : `${nm_raw} City`;
        else if (st_raw.includes("District")) base_nm = nm_raw.endsWith("District") ? nm_raw : `${nm_raw} District`;
        else if (st_raw.includes("Subprefecture")) base_nm = nm_raw.includes("Subprefecture") ? nm_raw : `${nm_raw} Subprefecture`;
        else base_nm = nm_raw;
      } else {
        let rom = kj_map[unit_kj] || unit_kj;
        base_nm = unit_kj.endsWith("郡") ? `${rom} District` : `${rom} City`;
      }

      let bnds = lib.GeosFramework.bounds(g_merged);
      let area_km2 = await lib.approxKm2(g_merged);
      let is_remote_isl = (bnds[1] < 31.5) || (bnds[2] > 141.5 && bnds[1] < 33.5);
      let part_count = (g_merged.type === "MultiPolygon") ? g_merged.coordinates.length : 1;
      let is_isl = is_remote_isl || (pref_en === "Okinawa" || pref_en === "Hokkaido") || (part_count > 1 && area_km2 < 1500.0);
      jp_adm2_drafts.push({
        allow_remote: is_remote_isl,
        endonym: unit_kj,
        geom: g_merged,
        idx: idx,
        is_island: is_isl,
        name_base: base_nm,
        pref_en: pref_en
      });
    }

    let name_counts = {};
    for (let i = 0; i < jp_adm2_drafts.length; i++) {
      let nb = jp_adm2_drafts[i].name_base;
      name_counts[nb] = (name_counts[nb] || 0) + 1;
    }
    let seen_jp_adm2 = new Set();
    for (let i = 0; i < jp_adm2_drafts.length; i++) {
      let d = jp_adm2_drafts[i];
      let nm = d.name_base;
      if (name_counts[nm] > 1) nm = `${nm} (${d.pref_en})`;
      if (seen_jp_adm2.has(nm)) nm = `${d.name_base} (${d.pref_en} ${d.idx})`;
      seen_jp_adm2.add(nm);
      entities.push({
        allow_remote: d.allow_remote,
        entity_uid: `CASTLE::JP_ADM2_${String(d.idx).padStart(4, "0")}`,
        intervals: [{
          adm_level: 2,
          endonym: d.endonym,
          geom: d.geom,
          name: nm,
          source: srcs.mlit_jp_adm2,
          t_end: t_end_max,
          t_start: t_post45_0
        }],
        is_island: d.is_island
      });
    }

    let skip_jp_pref = new Set(["白石県", "角田県", "仙台県", "仙台県（第1次）", "仙台県（第2次）", "磐前県", "宮城県"]);
    let seen_jp_ohm = new Set();
    for (let i = 0; i < ohm_adm23.length; i++) {
      let feat = ohm_adm23[i];
      let p = feat.props;
      let lvl = String(p.admin_level || "");
      if (lvl !== "5" && lvl !== "6") continue;
      let raw_nm = String(p.name || "").trim();
      if (/[\uac00-\ud7af]/.test(raw_nm + String(p["name:ko"] || ""))) continue;
      if (skip_jp_pref.has(raw_nm)) continue;
      let sd = String(p.start_date || "").trim();
      if (!sd) continue;
      let sd_t = lib.uf_time.parseDateStr(sd, 1, 1);
      if (!sd_t || sd_t[0] >= 1945) continue;
      let ed = String(p.end_date || "").trim();
      let ed_t = ed ? lib.uf_time.parseDateStr(ed, 12, 31) : [1945, 9, 2];
      let t0_o = lib.ts(sd_t[0], sd_t[1], sd_t[2]);
      let t1_o = Math.min(lib.ts(ed_t[0], ed_t[1], ed_t[2]), t_post45_0);
      if (t1_o <= t0_o) continue;
      let g_o = await repairInter(feat.geom, jp_land);
      if (!g_o || (await lib.approxKm2(g_o)) < 1.0) continue;
      let disp_nm = resolveOhmJpName(p, kj_map);
      if (!disp_nm) continue;
      if (seen_jp_ohm.has(disp_nm)) disp_nm = `${disp_nm} (${sd_t[0]})`;
      seen_jp_ohm.add(disp_nm);
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_ADM2_OHM_${p.osm_id}`,
        intervals: [{
          adm_level: 2,
          endonym: raw_nm,
          geom: g_o,
          name: disp_nm,
          source: srcs.ohm_pre45_adm2,
          t_end: t1_o,
          t_start: t0_o
        }],
        is_island: false
      });
    }

    let rok_38_mask = masks.rok_38;
    let dprk_38_mask = masks.dprk_38;
    let rok_dmz_mask = masks.rok_dmz;
    let dprk_dmz_mask = masks.dprk_dmz;

    let keijo_1914 = await repairInter(ohm[2695823][1], kr_land);
    let keijo_1936 = await repairInter(ohm[2861478][1], kr_land);

    let kp_fts = lib.loadJson(path.join(GLOBAL_ADM2, "gb_PRK_ADM2.geojson")).features || [];
    let zf_kp = lib.openZip(path.join(CASTLE_CENSUS, "geonames_KP.zip"));
    let kp_lines = zf_kp.readAsText("KP.txt", "utf8").split(/\r?\n/);
    let gn_kp_pts = [];
    let gn_kp_boxes = [];
    for (let i = 0; i < kp_lines.length; i++) {
      let cols = kp_lines[i].split("\t");
      if (cols.length > 10 && (cols[7] === "ADM2" || cols[7] === "PPLA2" || cols[7] === "PPLA" || cols[7] === "PPLC")) {
        let lon = parseFloat(cols[5]);
        let lat = parseFloat(cols[4]);
        let alts = cols[3].split(",");
        let hj = alts.filter(function (x) { return x && /^[\u4e00-\u9fff]+$/.test(x); });
        let hg = alts.filter(function (x) { return x && /[\uac00-\ud7af]/.test(x); });
        gn_kp_pts.push([{ coordinates: [lon, lat], type: "Point" }, { hg: hg, hj: hj, name: cols[1] }]);
        gn_kp_boxes.push([lon, lat, lon, lat]);
      }
    }
    let gn_kp_tree = lib.GeosFramework.buildSpatialIndex(gn_kp_boxes);

    let kp_curated = meta.kp_adm2_counties || {};
    let prk_raw_geoms = [];
    let prk_drafts = [];
    for (let idx = 0; idx < kp_fts.length; idx++) {
      let ft = kp_fts[idx];
      let sn = String((ft.properties || {}).shapeName || "").trim();
      let g = await repairInter(ft.geometry, kr_land);
      if (!g || (await lib.approxKm2(g)) < 1.0) continue;
      prk_raw_geoms.push(g);
      let c = await lib.GeosFramework.centroid(g);
      let ckey = (sn === "Unsan" && c && c[1] >= 39.85) ? `${sn}|N` : (sn === "Unsan" ? `${sn}|S` : sn);
      let cur = kp_curated[ckey];
      let spec;
      if (cur) {
        spec = Object.assign({}, cur);
      } else {
        let gb = lib.GeosFramework.bounds(g);
        let hit_idxs = gb ? gn_kp_tree.search(gb[0], gb[1], gb[2], gb[3]) : [];
        let hits = [];
        for (let x = 0; x < hit_idxs.length; x++) {
          let [pt, info] = gn_kp_pts[hit_idxs[x]];
          if (await lib.GeosFramework.contains(g, pt)) hits.push(info);
        }
        let sn4 = sn.slice(0, 4).toLowerCase();
        let best = hits.find(function (r) {
          let rl = r.name.toLowerCase();
          return rl.startsWith(sn4) || rl.includes(sn4);
        }) || (hits.length > 0 ? hits[0] : null);
        let clean_nm = sn.endsWith("Dist.")
          ? `${sn.slice(0, -5)} District`
          : ((sn.endsWith("City") || sn.endsWith("County") || sn.endsWith("District")) ? sn : `${sn} County`);
        let hg_pick = (best && best.hg.length > 0) ? best.hg[best.hg.length - 1] : "";
        let hj_pick = (best && best.hj.length > 0) ? best.hj[best.hj.length - 1] : "";
        if (hg_pick && !(hg_pick.endsWith("군") || hg_pick.endsWith("시") || hg_pick.endsWith("구역") || hg_pick.endsWith("구"))) {
          hg_pick = clean_nm.endsWith("City") ? `${hg_pick}시` : `${hg_pick}군`;
        }
        if (hj_pick && !(hj_pick.endsWith("郡") || hj_pick.endsWith("市") || hj_pick.endsWith("區域") || hj_pick.endsWith("區"))) {
          hj_pick = clean_nm.endsWith("City") ? `${hj_pick}市` : `${hj_pick}郡`;
        }
        spec = { cn: hj_pick, ko: hg_pick, name: clean_nm };
      }
      prk_drafts.push({ geom: g, idx: idx, spec: spec });
    }
    let prk_raw_union = await repairUnion(prk_raw_geoms);

    let kr_fts = lib.loadJson(path.join(GLOBAL_ADM2, "gb_KOR_ADM2.geojson")).features || [];
    let zf_cb = lib.openZip(path.join(CASTLE_CENSUS, "gh_southkorea_population.zip"));
    let kr_cb = JSON.parse(zf_cb.readAsText("southkorea-population-master/codebook/codebook-20100401-06-translation.json", "utf8"));
    let sig_by_en = {};
    for (let i = 0; i < kr_cb.length; i++) {
      let r = kr_cb[i];
      if ((r.code || "").length === 5) {
        let ek = r.en.trim().toLowerCase();
        if (!sig_by_en[ek]) sig_by_en[ek] = [];
        sig_by_en[ek].push(r);
      }
    }

    let kr_adm1_list = Object.entries(kr_adm1);
    let kr_overrides = meta.kr_adm2_overrides || {};
    let rok_raw_geoms = [];
    let seen_kr_names = new Set();
    for (let idx = 0; idx < kr_fts.length; idx++) {
      let ft = kr_fts[idx];
      let sn = String((ft.properties || {}).shapeName || "").trim();
      let g = await repairInter(ft.geometry, kr_land);
      if (!g || (await lib.approxKm2(g)) < 0.5) continue;

      let prov_nm = kr_adm1_list[0][0];
      let best_ov_area = -1.0;
      let gb = lib.GeosFramework.bounds(g);
      for (let x = 0; x < kr_adm1_list.length; x++) {
        let [p_k, p_g] = kr_adm1_list[x];
        let pb = lib.GeosFramework.bounds(p_g);
        if (pb && gb && (pb[2] < gb[0] || gb[2] < pb[0] || pb[3] < gb[1] || gb[3] < pb[1])) continue;
        let inter_g = await lib.GeosFramework.intersection(g, p_g);
        let a = inter_g ? await lib.GeosFramework.area(inter_g) : 0.0;
        if (a > best_ov_area) { best_ov_area = a; prov_nm = p_k; }
      }

      let ov = kr_overrides[`${sn}|${prov_nm}`] || kr_overrides[sn] || null;
      let disp_nm;
      let ko_nm;
      let sn_clean = "";
      if (sn === "Sejong-si") {
        disp_nm = "Yeongi County";
        ko_nm = "연기군";
      } else if (ov) {
        disp_nm = ov.name;
        ko_nm = ov.ko;
      } else {
        sn_clean = sn.split(" [")[0].trim();
        let hits = sig_by_en[sn_clean.toLowerCase()] || [];
        if (hits.length === 0) continue;
        let h = hits[0];
        ko_nm = h.ko;
        if (sn_clean.endsWith("-si")) disp_nm = `${sn_clean.slice(0, -3)} City`;
        else if (sn_clean.endsWith("-gun")) disp_nm = `${sn_clean.slice(0, -4)} County`;
        else if (sn_clean.endsWith("-gu")) disp_nm = `${sn_clean.slice(0, -3)} District`;
        else if (sn_clean === "Jeju" || sn_clean === "Seogwipo") disp_nm = `${sn_clean} City`;
        else disp_nm = sn_clean;
      }
      if (seen_kr_names.has(disp_nm)) disp_nm = `${disp_nm} (${prov_nm})`;
      seen_kr_names.add(disp_nm);

      let g_clean = prk_raw_union ? await repairDiff(g, prk_raw_union) : g;
      if (!g_clean || (await lib.approxKm2(g_clean)) < 0.5) continue;
      rok_raw_geoms.push(g_clean);

      let c_clean = await lib.GeosFramework.centroid(g_clean);
      let is_isl = (prov_nm === "Jeju") || (sn_clean === "Ulleung-gun" || sn_clean === "Ongjin-gun") || (c_clean && c_clean[0] > 130.5);
      let t_rok_stop = (sn === "Sejong-si") ? lib.ts(2012, 7, 1) : t_end_max;

      let ivs = [];
      let g_45 = rok_38_mask ? await repairInter(g_clean, rok_38_mask) : g_clean;
      if (g_45 && (await lib.approxKm2(g_45)) > 2.0) {
        ivs.push({ adm_level: 2, endonym: ko_nm, geom: g_45, name: disp_nm, source: srcs.geoboundaries_kr_adm2, t_end: lib.ts(1953, 7, 27), t_start: lib.ts(1945, 9, 8) });
      }
      let g_53 = rok_dmz_mask ? await repairInter(g_clean, rok_dmz_mask) : g_clean;
      if (g_53 && (await lib.approxKm2(g_53)) > 2.0) {
        ivs.push({ adm_level: 2, endonym: ko_nm, geom: g_53, name: disp_nm, source: srcs.geoboundaries_kr_adm2, t_end: t_rok_stop, t_start: lib.ts(1953, 7, 27) });
        if (sn === "Sejong-si") {
          ivs.push({ adm_level: 2, endonym: "세종특별자치시", geom: g_53, name: "Sejong Special Self-Governing City", source: srcs.geoboundaries_kr_adm2, t_end: t_end_max, t_start: lib.ts(2012, 7, 1) });
        }
      }
      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          entity_uid: `CASTLE::KR_L2_ROK_${String(idx).padStart(3, "0")}`,
          intervals: ivs,
          is_island: Boolean(is_isl)
        });
      }
    }

    let rok_raw_union = await repairUnion(rok_raw_geoms);
    let seen_kp_names = new Set();
    for (let i = 0; i < prk_drafts.length; i++) {
      let d = prk_drafts[i];
      let sp = d.spec;
      let g = d.geom;
      let disp_nm = sp.name;
      if (seen_kp_names.has(disp_nm)) disp_nm = `${disp_nm} (${d.idx})`;
      seen_kp_names.add(disp_nm);
      let ko_nm = sp.ko;
      let hist_nm = sp.hist_name || disp_nm;
      let hist_ko = sp.hist_ko || ko_nm;
      let hist_end = sp.hist_end ? lib.ts(sp.hist_end[0], sp.hist_end[1], sp.hist_end[2]) : null;

      let g_45 = dprk_38_mask ? await repairInter(g, dprk_38_mask) : g;
      let g_53 = dprk_dmz_mask ? await repairInter(g, dprk_dmz_mask) : g;
      let g_45_safe0 = (rok_raw_union && g_45) ? await repairDiff(g_45, rok_raw_union) : g_45;

      let ivs = [];
      let emitKpPost = async function (arg0_t0, arg1_t1, arg2_g) {
        if (!arg2_g || (await lib.approxKm2(arg2_g)) <= 2.0 || arg1_t1 <= arg0_t0) return;
        if (hist_end !== null && arg0_t0 < hist_end && hist_end < arg1_t1) {
          ivs.push(
            { adm_level: 2, endonym: hist_ko, geom: arg2_g, name: hist_nm, source: srcs.geoboundaries_kp_adm2, t_end: hist_end, t_start: arg0_t0 },
            { adm_level: 2, endonym: ko_nm, geom: arg2_g, name: disp_nm, source: srcs.geoboundaries_kp_adm2, t_end: arg1_t1, t_start: hist_end }
          );
        } else if (hist_end !== null && arg1_t1 <= hist_end) {
          ivs.push({ adm_level: 2, endonym: hist_ko, geom: arg2_g, name: hist_nm, source: srcs.geoboundaries_kp_adm2, t_end: arg1_t1, t_start: arg0_t0 });
        } else {
          ivs.push({ adm_level: 2, endonym: ko_nm, geom: arg2_g, name: disp_nm, source: srcs.geoboundaries_kp_adm2, t_end: arg1_t1, t_start: arg0_t0 });
        }
      };

      await emitKpPost(lib.ts(1945, 9, 2), lib.ts(1945, 9, 8), g_45_safe0);
      await emitKpPost(lib.ts(1945, 9, 8), lib.ts(1953, 7, 27), g_45);
      await emitKpPost(lib.ts(1953, 7, 27), t_end_max, g_53);

      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          entity_uid: `CASTLE::KR_L2_PRK_${String(d.idx).padStart(3, "0")}`,
          intervals: ivs,
          is_island: false
        });
      }
    }

    let kr_gun_names = meta.ohm_kr_gun_names || {};
    let skip_kr_ohm = new Set([2889908, 2695823, 2861478]);
    let seen_kr_ohm = new Set();
    for (let i = 0; i < ohm_adm23.length; i++) {
      let feat = ohm_adm23[i];
      let p = feat.props;
      let oid = parseInt(p.osm_id || 0, 10);
      if (skip_kr_ohm.has(oid) || String(p.admin_level || "") !== "6") continue;
      let raw_nm = String(p.name || "").trim();
      let comb = raw_nm + String(p["name:ko"] || "");
      if (!/[\uac00-\ud7af\u4e00-\u9fff]/.test(comb)) continue;
      if (!/[\uac00-\ud7af]/.test(comb)) continue;
      let sd = String(p.start_date || "").trim();
      if (!sd) continue;
      let sd_t = lib.uf_time.parseDateStr(sd, 1, 1);
      if (!sd_t || sd_t[0] >= 1945) continue;
      let ed = String(p.end_date || "").trim();
      let ed_t = ed ? lib.uf_time.parseDateStr(ed, 12, 31) : [1945, 9, 2];
      let t0_o = lib.ts(sd_t[0], sd_t[1], sd_t[2]);
      let t1_o = Math.min(lib.ts(ed_t[0], ed_t[1], ed_t[2]), t_post45_0);
      if (t1_o <= t0_o) continue;
      let g_o = await repairInter(feat.geom, kr_land);
      if (!g_o || (await lib.approxKm2(g_o)) < 1.0) continue;

      let nm_en = toAsciiLatin(p["name:en"] || p.int_name || "");
      let has_non_ext = false;
      for (let x = 0; x < nm_en.length; x++) {
        if (nm_en.charCodeAt(x) > 0x024F) { has_non_ext = true; break; }
      }
      let disp_nm;
      if (nm_en && /[a-z]/i.test(nm_en) && !has_non_ext) disp_nm = nm_en;
      else if (kr_gun_names[raw_nm] !== undefined) disp_nm = kr_gun_names[raw_nm];
      else disp_nm = romanizeHangul(raw_nm);
      if (!disp_nm) continue;
      if (seen_kr_ohm.has(disp_nm)) disp_nm = `${disp_nm} (${sd_t[0]})`;
      seen_kr_ohm.add(disp_nm);

      let ivs = [];
      let t_k14 = lib.ts(1914, 4, 1);
      let t_k36 = lib.ts(1936, 3, 21);
      if (t0_o < t_k14 && t1_o > t_k14) {
        ivs.push({ adm_level: 2, endonym: raw_nm, geom: g_o, name: disp_nm, source: srcs.ohm_pre45_adm2, t_end: t_k14, t_start: t0_o });
        t0_o = t_k14;
      }
      if (t0_o < t_k36 && t1_o > t_k36) {
        let g_k14 = keijo_1914 ? await repairDiff(g_o, keijo_1914) : g_o;
        if (g_k14 && (await lib.approxKm2(g_k14)) > 1.0) {
          ivs.push({ adm_level: 2, endonym: raw_nm, geom: g_k14, name: disp_nm, source: srcs.ohm_pre45_adm2, t_end: t_k36, t_start: t0_o });
        }
        t0_o = t_k36;
      }
      if (t1_o > t0_o) {
        let sub_k = (t0_o >= t_k36) ? keijo_1936 : ((t0_o >= t_k14) ? keijo_1914 : null);
        let g_fin = sub_k ? await repairDiff(g_o, sub_k) : g_o;
        if (g_fin && (await lib.approxKm2(g_fin)) > 1.0) {
          ivs.push({ adm_level: 2, endonym: raw_nm, geom: g_fin, name: disp_nm, source: srcs.ohm_pre45_adm2, t_end: t1_o, t_start: t0_o });
        }
      }
      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          entity_uid: `CASTLE::KR_ADM2_OHM_${oid}`,
          intervals: ivs,
          is_island: (raw_nm === "울릉도" || raw_nm === "울도군" || raw_nm === "탐라군" || raw_nm === "제주목")
        });
      }
    }

    //Return statement
    return entities;
  };

  module.exports = {
    buildAdm2Entities: buildAdm2Entities
  };
}
