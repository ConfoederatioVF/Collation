//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  CASTLE_CENSUS,
  GLOBAL_ADM2,
  repairInter,
  resolveOhmJpName,
  romanizeHangul,
  toAsciiLatin
} = require("./helpers.js");

//Initialise functions
{
  /**
   * Constructs Tier-1 pre-1945 OHM and post-1945 MLIT/GADM ADM3 entities (Japan + ROK).
   * @alias castle.adm3.buildAdm3Entities
   *
   * @param {Object} arg0_data
   * @param {Object} arg1_meta
   * @param {Object} arg2_tables
   * @param {Object} arg3_masks
   * @param {Object} arg4_kj_map
   * @param {Object} arg5_by_jis
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildAdm3Entities = async function (arg0_data, arg1_meta, arg2_tables, arg3_masks, arg4_kj_map, arg5_by_jis) {
    //Convert from parameters
    let by_jis = arg5_by_jis || {};
    let data = arg0_data;
    let kj_map = arg4_kj_map || {};
    let masks = arg3_masks || {};
    let meta = arg1_meta;
    let tables = arg2_tables || {};

    //Declare local instance variables
    let entities = [];
    let jp_land = data.jp_land;
    let kr_land = data.kr_land;
    let ohm_adm23 = data.ohm_adm23 || [];
    let srcs = meta.sources;
    let t_end_max = lib.ts(2026, 1, 2);
    let t_post45_0 = lib.ts(1945, 9, 2);

    let n03_path = path.join(GLOBAL_ADM2, "mlit_JPN_N03_2021_designated_city.geojson");
    let n03_fts = lib.loadJson(n03_path).features || [];
    let nt_jis = new Set(meta.jp_northern_territories_jis || []);
    let kanji_to_pref = {};
    for (let [k, v] of Object.entries(meta.jp_prefecture_kanji)) {
      kanji_to_pref[v] = toAsciiLatin(k);
    }
    let rom_ov = meta.jp_adm3_romaji_overrides || {};
    let suffix_map = { "区": "Ward", "市": "City", "村": "Village", "町": "Town" };

    let jp_drafts = [];
    for (let i = 0; i < n03_fts.length; i++) {
      let ft = n03_fts[i];
      let p = ft.properties || {};
      let jis5 = String(p.N03_007 || "").trim();
      if (!jis5 || nt_jis.has(jis5) || !ft.geometry) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      let pref_kj = String(p.N03_001 || "").trim();
      let pref_en = kanji_to_pref[pref_kj] || pref_kj;
      let muni_kj = String(p.N03_004 || p.N03_003 || "").trim();
      let disp_base;
      let endo;
      if (rom_ov[jis5] !== undefined) {
        let ov = rom_ov[jis5];
        disp_base = ov.name;
        pref_en = ov.pref || pref_en;
        endo = ov.endonym || muni_kj;
      } else if (by_jis[jis5] !== undefined) {
        let rec = by_jis[jis5];
        let raw_rom = rec.name.replace(/\s+(Shi|Cho|Machi|Mura|Son|Ku)$/i, "");
        let u_type = (muni_kj && suffix_map[muni_kj[muni_kj.length - 1]]) ? suffix_map[muni_kj[muni_kj.length - 1]] : "Municipality";
        disp_base = raw_rom.endsWith(u_type) ? raw_rom : `${raw_rom} ${u_type}`;
        pref_en = rec.pref;
        endo = muni_kj;
      } else {
        disp_base = resolveOhmJpName({ name: muni_kj }, kj_map) || `JIS_${jis5}`;
        endo = muni_kj;
      }

      let bnds = lib.GeosFramework.bounds(g);
      let area_km2 = await lib.approxKm2(g);
      let is_remote_isl = (bnds[1] < 31.5) || (bnds[2] > 141.5 && bnds[1] < 33.5);
      let part_count = (g.type === "MultiPolygon") ? g.coordinates.length : 1;
      let is_isl = is_remote_isl || (pref_en === "Okinawa" || pref_en === "Hokkaido") || (part_count > 1 && area_km2 < 1500.0);
      jp_drafts.push({
        allow_remote: is_remote_isl,
        endonym: endo,
        geom: g,
        is_island: is_isl,
        jis5: jis5,
        name_base: disp_base,
        pref_en: pref_en
      });
    }

    let jp3_counts = {};
    for (let i = 0; i < jp_drafts.length; i++) {
      let nb = jp_drafts[i].name_base;
      jp3_counts[nb] = (jp3_counts[nb] || 0) + 1;
    }
    let seen_jp3 = new Set();
    for (let i = 0; i < jp_drafts.length; i++) {
      let d = jp_drafts[i];
      let nm = d.name_base;
      if (jp3_counts[nm] > 1) nm = `${nm} (${d.pref_en})`;
      if (seen_jp3.has(nm)) nm = `${d.name_base} (${d.pref_en} ${d.jis5})`;
      seen_jp3.add(nm);
      entities.push({
        allow_remote: d.allow_remote,
        entity_uid: `CASTLE::JP_ADM3_${d.jis5}`,
        intervals: [{
          adm_level: 3,
          endonym: d.endonym,
          geom: d.geom,
          name: nm,
          source: srcs.mlit_jp_adm3,
          t_end: t_end_max,
          t_start: t_post45_0
        }],
        is_island: d.is_island
      });
    }

    let seen_jp3_ohm = new Set();
    for (let i = 0; i < ohm_adm23.length; i++) {
      let feat = ohm_adm23[i];
      let p = feat.props;
      if (String(p.admin_level || "") !== "7") continue;
      let raw_nm = String(p.name || "").trim();
      if (/[\uac00-\ud7af]/.test(raw_nm + String(p["name:ko"] || ""))) continue;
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
      if (!g_o || (await lib.approxKm2(g_o)) < 0.2) continue;
      let disp_nm = resolveOhmJpName(p, kj_map);
      if (!disp_nm) continue;
      if (seen_jp3_ohm.has(disp_nm)) disp_nm = `${disp_nm} (${sd_t[0]})`;
      seen_jp3_ohm.add(disp_nm);
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_ADM3_OHM_${p.osm_id}`,
        intervals: [{
          adm_level: 3,
          endonym: raw_nm,
          geom: g_o,
          name: disp_nm,
          source: srcs.ohm_pre45_adm3,
          t_end: t1_o,
          t_start: t0_o
        }],
        is_island: false
      });
    }

    let rok_38_mask = masks.rok_38;
    let rok_dmz_mask = masks.rok_dmz;
    let kor3_fts = lib.loadJson(path.join(GLOBAL_ADM2, "gadm41_KOR_ADM3.geojson")).features || [];

    let zf_cb = lib.openZip(path.join(CASTLE_CENSUS, "gh_southkorea_population.zip"));
    let kr_cb = JSON.parse(zf_cb.readAsText("southkorea-population-master/codebook/codebook-20100401-06-translation.json", "utf8"));
    let adm3_ko_by_norm = {};
    let adm3_stem_ko = {};
    for (let i = 0; i < kr_cb.length; i++) {
      let r = kr_cb[i];
      if ((r.code || "").length >= 7) {
        let en_clean = toAsciiLatin(r.en).replace(/\([^)]*\)/g, "");
        let en_norm = en_clean.toLowerCase().replace(/[^a-z0-9]/g, "");
        let ko_clean = String(r.ko || "").replace(/\([^)]*\)/g, "").trim();
        if (en_norm && ko_clean) {
          if (adm3_ko_by_norm[en_norm] === undefined) adm3_ko_by_norm[en_norm] = ko_clean;
          let stem = en_norm.replace(/(dong|eup|myeon|ri)$/, "");
          let stem_nodig = stem.replace(/\d+$/, "");
          let ko_stem = ko_clean.replace(/(동|읍|면|리)$/, "");
          let ko_stem_nodig = ko_stem.replace(/\d+$/, "");
          if (stem && ko_stem && adm3_stem_ko[stem] === undefined) adm3_stem_ko[stem] = ko_stem;
          if (stem_nodig && ko_stem_nodig && adm3_stem_ko[stem_nodig] === undefined) adm3_stem_ko[stem_nodig] = ko_stem_nodig;
        }
      }
    }

    let gn_kr_zip = path.join(CASTLE_CENSUS, "geonames_KR.zip");
    if (fs.existsSync(gn_kr_zip)) {
      let zf_kr = lib.openZip(gn_kr_zip);
      let kr_lines = zf_kr.readAsText("KR.txt", "utf8").split(/\r?\n/);
      for (let i = 0; i < kr_lines.length; i++) {
        let cols = kr_lines[i].split("\t");
        if (cols.length > 3 && cols[3]) {
          let alts = cols[3].split(",");
          let hangul = [];
          for (let x = 0; x < alts.length; x++) {
            let a = alts[x].trim();
            if (/[\uac00-\ud7a3]/.test(a)) hangul.push(a);
          }
          if (hangul.length > 0) {
            let ko_val = hangul[0].replace(/\([^)]*\)/g, "").trim();
            let cands = [cols[1], cols[2]].concat(alts);
            for (let x = 0; x < cands.length; x++) {
              let nm_c = cands[x];
              if (!/[\uac00-\ud7a3]/.test(nm_c)) {
                let nrm = toAsciiLatin(nm_c.replace(/\([^)]*\)/g, "")).toLowerCase().replace(/[^a-z0-9]/g, "");
                if (nrm && ko_val) {
                  if (adm3_ko_by_norm[nrm] === undefined) adm3_ko_by_norm[nrm] = ko_val;
                  let st = nrm.replace(/(dong|eup|myeon|ri)$/, "");
                  let st_nd = st.replace(/\d+$/, "");
                  let kst = ko_val.replace(/(동|읍|면|리)$/, "");
                  let kst_nd = kst.replace(/\d+$/, "");
                  if (st && kst && adm3_stem_ko[st] === undefined) adm3_stem_ko[st] = kst;
                  if (st_nd && kst_nd && adm3_stem_ko[st_nd] === undefined) adm3_stem_ko[st_nd] = kst_nd;
                }
              }
            }
          }
        }
      }
    }

    let suff_ko_map = { dong: "동", eup: "읍", myeon: "면", ri: "리" };
    let kr3_endo_overrides = tables.kr3_endo_overrides || {};
    let kr3_drafts = [];
    for (let idx = 0; idx < kor3_fts.length; idx++) {
      let ft = kor3_fts[idx];
      let p = ft.properties || {};
      if (!ft.geometry) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      if ((await lib.approxKm2(g)) < 0.02) continue;
      let n1 = toAsciiLatin(p.NAME_1 || "");
      let n2 = toAsciiLatin(p.NAME_2 || "");
      let n3 = toAsciiLatin(p.NAME_3 || "");
      let t3 = String(p.TYPE_3 || "").trim().toLowerCase();
      if (!n3) continue;
      let suff = (t3 === "dong" || t3 === "eup" || t3 === "myeon" || t3 === "ri") ? `-${t3}` : "";
      let disp_base = n3.toLowerCase().endsWith(suff) ? n3 : `${n3}${suff}`;
      let disp_clean = disp_base.replace(/\([^)]*\)/g, "");
      let ko_norm = disp_clean.toLowerCase().replace(/[^a-z0-9]/g, "");
      let ko_endo = adm3_ko_by_norm[ko_norm] || kr3_endo_overrides[ko_norm] || "";
      if (!ko_endo) {
        let n3_no_suff = n3.replace(/\([^)]*\)/g, "").replace(/-(dong|eup|myeon|ri)$/i, "");
        let n3_norm = n3_no_suff.toLowerCase().replace(/[^a-z0-9]/g, "");
        let m_dig = /^([a-z]+?)(\d+)$/.exec(n3_norm);
        if (adm3_stem_ko[n3_norm] !== undefined && suff_ko_map[t3] !== undefined) {
          ko_endo = adm3_stem_ko[n3_norm] + suff_ko_map[t3];
        } else if (m_dig && adm3_stem_ko[m_dig[1]] !== undefined && suff_ko_map[t3] !== undefined) {
          ko_endo = adm3_stem_ko[m_dig[1]] + m_dig[2] + suff_ko_map[t3];
        }
      }
      kr3_drafts.push({
        endonym: ko_endo,
        geom: g,
        gid: String(p.GID_3 || idx),
        idx: idx,
        n1: n1,
        n2: n2,
        name_base: disp_base
      });
    }

    let kr3_counts = {};
    let kr3_n2_counts = {};
    for (let i = 0; i < kr3_drafts.length; i++) {
      let d = kr3_drafts[i];
      kr3_counts[d.name_base] = (kr3_counts[d.name_base] || 0) + 1;
      let k2 = `${d.name_base}\u0000${d.n2}`;
      kr3_n2_counts[k2] = (kr3_n2_counts[k2] || 0) + 1;
    }

    let seen_kr3 = new Set();
    for (let i = 0; i < kr3_drafts.length; i++) {
      let d = kr3_drafts[i];
      let nm = d.name_base;
      if (kr3_counts[nm] > 1) {
        if (kr3_n2_counts[`${nm}\u0000${d.n2}`] > 1) nm = `${nm} (${d.n2}, ${d.n1})`;
        else nm = `${nm} (${d.n2})`;
      }
      while (seen_kr3.has(nm)) {
        let gid_parts = d.gid.split(".");
        nm = `${nm} [${gid_parts[gid_parts.length - 1]}]`;
      }
      seen_kr3.add(nm);

      let g = d.geom;
      let c_g = await lib.GeosFramework.centroid(g);
      let is_isl = (d.n1 === "Jeju") || (d.n2 === "Ulleung" || d.n2 === "Ongjin") || (c_g && c_g[0] > 130.5);
      let g_b = lib.GeosFramework.bounds(g);
      let g_45;
      let g_53;
      if (g_b && g_b[3] >= 37.3) {
        g_45 = rok_38_mask ? await repairInter(g, rok_38_mask) : g;
        g_53 = rok_dmz_mask ? await repairInter(g, rok_dmz_mask) : g;
      } else {
        g_45 = g;
        g_53 = g;
      }

      let ivs = [];
      if (g_45 && (await lib.approxKm2(g_45)) >= 0.05) {
        ivs.push({ adm_level: 3, endonym: d.endonym, geom: g_45, name: nm, source: srcs.gadm_kr_adm3, t_end: lib.ts(1953, 7, 27), t_start: lib.ts(1945, 9, 8) });
      }
      if (g_53 && (await lib.approxKm2(g_53)) >= 0.05) {
        ivs.push({ adm_level: 3, endonym: d.endonym, geom: g_53, name: nm, source: srcs.gadm_kr_adm3, t_end: t_end_max, t_start: lib.ts(1953, 7, 27) });
      }
      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          entity_uid: `CASTLE::KR_L3_ROK_${String(d.idx).padStart(4, "0")}`,
          intervals: ivs,
          is_island: Boolean(is_isl)
        });
      }
    }

    let seen_kgu = new Set();
    for (let i = 0; i < ohm_adm23.length; i++) {
      let feat = ohm_adm23[i];
      let p = feat.props;
      if (String(p.admin_level || "") !== "7") continue;
      let raw_nm = String(p.name || "").trim();
      if (!/[\uac00-\ud7af]/.test(raw_nm + String(p["name:ko"] || ""))) continue;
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
      if (!g_o || (await lib.approxKm2(g_o)) < 0.2) continue;
      let nm_en = toAsciiLatin(p["name:en"] || romanizeHangul(raw_nm));
      nm_en = nm_en ? (nm_en.slice(0, 1).toUpperCase() + nm_en.slice(1)) : romanizeHangul(raw_nm);
      if (seen_kgu.has(nm_en)) nm_en = `${nm_en} (${sd_t[0]})`;
      seen_kgu.add(nm_en);
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::KR_L3_KEIJO_${p.osm_id}`,
        intervals: [{
          adm_level: 3,
          endonym: raw_nm,
          geom: g_o,
          name: nm_en,
          source: srcs.ohm_pre45_adm3,
          t_end: t1_o,
          t_start: t0_o
        }],
        is_island: false
      });
    }

    //Return statement
    return entities;
  };

  module.exports = {
    buildAdm3Entities: buildAdm3Entities
  };
}
