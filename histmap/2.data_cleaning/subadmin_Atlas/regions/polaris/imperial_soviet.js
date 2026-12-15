//Import modules
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  canonicalImpKey,
  cleanText,
  clipToLand,
  CYR_RE,
  geomDiff,
  geomIntersect,
  GIS_CACHE,
  HIST_LAYERS,
  isNonPolarisImperial,
  loadGeojson,
  OHM_PATH,
  parseOhmTs,
  PLATES_DIR,
  repairAntimeridian,
  resolveAndEmit,
  splitAndSubtract,
  translitCyrToLat
} = require("./helpers.js");

//Initialise functions
{
  let uParts = async function (arg0_parts) {
    let valid = (arg0_parts || []).filter(Boolean);
    //Return statement
    return valid.length > 0 ? await lib.uGeoms(valid) : null;
  };

  let clipToPolitiesAtTs = async function (arg0_geom, arg1_df, arg2_ts, arg3_sids) {
    if (!arg0_geom || !arg1_df) return arg0_geom;
    let keep_set = new Set((arg3_sids || []).map(function (x) { return parseInt(x, 10); }));
    let cands = arg1_df.queryActiveCandidates(arg0_geom, arg2_ts, 0.0) || [];
    let parts = [];
    for (let i = 0; i < cands.length; i++) {
      let [iv, poly] = cands[i];
      if (keep_set.has(parseInt(iv.state_id, 10)) && poly) parts.push(poly);
    }
    let u_pol = parts.length > 0 ? await uParts(parts) : null;
    //Return statement
    return u_pol ? await geomIntersect(arg0_geom, u_pol) : null;
  };

  /**
   * Extracts 1815-1856 ADM1+ADM2 (Piadyshev Uezdy), 1856-1890 ADM1, 1890-1917 ADM1, and 1917-1922 Civil War gap-fill.
   * @alias polaris.imperial_soviet.extractImperialEras
   */
  let extractImperialEras = async function (arg0_records, arg1_excl, arg2_df, arg3_meta, arg4_tables, arg5_masks) {
    //Convert from parameters
    let df = arg2_df;
    let excl = arg1_excl;
    let masks = arg5_masks;
    let meta = arg3_meta;
    let records = arg0_records;
    let tables = arg4_tables;

    //Declare local instance variables
    let e20 = loadGeojson(path.join(HIST_LAYERS, "empire_gubernii_1820s.geojson"));
    let e97 = loadGeojson(path.join(HIST_LAYERS, "empire_boundaries_1897_census.geojson"));
    let fin_keys = new Set(["abo", "kuopio", "nyland", "st_michel", "tavastehus", "uleaborg", "vasa", "vyborg"]);
    let imp_meta = meta.imperial_adm1_meta;
    let irr = loadGeojson(path.join(HIST_LAYERS, "tsardom_irregular_regions.geojson"));
    let obl = loadGeojson(path.join(HIST_LAYERS, "empire_provinces_oblasti.geojson"));
    let seen_20 = new Set();
    let src_20 = meta.sources.imperiia_1820s;
    let voe = loadGeojson(path.join(HIST_LAYERS, "tsardom_voevodstvos.geojson"));

    //1. 1815-1856 ADM1
    for (let i = 0; i < e20.length; i++) {
      let ft = e20[i];
      let raw = String((ft.properties || {}).Guberniia_ || "");
      if (isNonPolarisImperial(raw) || raw.toLowerCase().includes("finland")) continue;
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || seen_20.has(key)) continue;
      seen_20.add(key);
      let m = imp_meta[key];
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      await resolveAndEmit(
        records, excl, `POL_IMP20_${key.toUpperCase()}`,
        [{ t_start: lib.ts(1815, 6, 9), t_end: lib.ts(1856, 1, 1), geom: g, name: m.pre1873_name || m.name, endonym: m.pre1873_endo || m.endonym, adm_level: 1, source: src_20 }],
        df, meta, tables, {
          allow_remote_polity: Boolean(m.allow_remote),
          allow_non_polaris_polity: ["yakutsk", "irkutsk", "arkhangelsk"].includes(key),
          cross_region_key: m.cross_region_key
        }
      );
    }

    let obl_irr = obl.concat(irr);
    for (let i = 0; i < obl_irr.length; i++) {
      let ft = obl_irr[i];
      let raw = String((ft.properties || {}).Name_eng || "");
      if (isNonPolarisImperial(raw)) continue;
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || seen_20.has(key)) continue;
      seen_20.add(key);
      let m = imp_meta[key];
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      await resolveAndEmit(
        records, excl, `POL_IMP20_${key.toUpperCase()}`,
        [{ t_start: lib.ts(1815, 6, 9), t_end: lib.ts(1856, 1, 1), geom: g, name: m.pre1873_name || m.name, endonym: m.pre1873_endo || m.endonym, adm_level: 1, source: src_20 }],
        df, meta, tables, { allow_remote_polity: Boolean(m.allow_remote), cross_region_key: m.cross_region_key }
      );
    }

    for (let i = 0; i < voe.length; i++) {
      let ft = voe[i];
      let raw = String((ft.properties || {}).Name_eng || "");
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || seen_20.has(key)) continue;
      seen_20.add(key);
      let m = imp_meta[key];
      await resolveAndEmit(
        records, excl, `POL_IMP20_POL_${key.toUpperCase()}`,
        [{ t_start: lib.ts(1816, 1, 16), t_end: lib.ts(1837, 3, 7), geom: ft.geometry, name: m.name, endonym: m.endonym, adm_level: 1, source: src_20 }],
        df, meta, tables
      );
    }

    for (let i = 0; i < e97.length; i++) {
      let ft = e97[i];
      let raw = String((ft.properties || {}).NAMEENG || "");
      let key = canonicalImpKey(raw, tables);
      if (!fin_keys.has(key) || seen_20.has(key)) continue;
      seen_20.add(key);
      let m = imp_meta[key];
      await resolveAndEmit(
        records, excl, `POL_IMP_FIN_${key.toUpperCase()}`,
        [{ t_start: lib.ts(1815, 6, 9), t_end: lib.ts(1890, 1, 1), geom: ft.geometry, name: m.name, endonym: m.endonym, adm_level: 1, source: src_20 }],
        df, meta, tables
      );
    }

    //2. 1820s ADM2 Uezdy
    let src_uz = meta.sources.imperiia_uezdy;
    let uez_lookup = meta._native_lookup.uez || {};
    let uz_groups = {};
    let uez_feats = loadGeojson(path.join(HIST_LAYERS, "imperiia_districts_uezdy.geojson"));
    for (let i = 0; i < uez_feats.length; i++) {
      let ft = uez_feats[i];
      let p = ft.properties || {};
      let a2 = cleanText(p.Admin_2nd || "");
      let nm_trs = cleanText(p.Name_trs || "");
      let gid_str = String(p.GazID || "");
      if (!nm_trs || isNonPolarisImperial(a2) || isNonPolarisImperial(nm_trs) || !uez_lookup[gid_str]) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      if (!uz_groups[gid_str]) uz_groups[gid_str] = [];
      uz_groups[gid_str].push([a2, uez_lookup[gid_str].name, uez_lookup[gid_str].endonym, g]);
    }
    let gid_keys = Object.keys(uz_groups).sort();
    for (let i = 0; i < gid_keys.length; i++) {
      let gid_str = gid_keys[i];
      let parts = uz_groups[gid_str];
      for (let sub_i = 0; sub_i < parts.length; sub_i++) {
        let [a2, disp_base, endo, g] = parts[sub_i];
        let disp = parts.length > 1 ? `${disp_base} (${sub_i + 1})` : disp_base;
        let slug = disp.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
        let a2_l = a2.toLowerCase();
        let is_rem = a2_l.includes("arkhang") || a2_l.includes("iakut") || a2_l.includes("irkut") || a2_l.includes("tobol");
        await resolveAndEmit(
          records, excl, `POL_UEZD_${gid_str}_${slug}`,
          [{ t_start: lib.ts(1820, 1, 1), t_end: lib.ts(1917, 3, 15), geom: g, name: disp, endonym: endo, adm_level: 2, source: src_uz }],
          df, meta, tables, { allow_remote_polity: is_rem, exclude_state_ids: [4091, 4092] }
        );
      }
    }

    //3. 1856-1890 ADM1
    let src_56 = meta.sources.imperiia_1856;
    let seen_56 = new Set();
    let e56_feats = loadGeojson(path.join(HIST_LAYERS, "empire_provinces_1856.geojson"));
    for (let i = 0; i < e56_feats.length; i++) {
      let ft = e56_feats[i];
      let raw = String((ft.properties || {}).Name_eng || "");
      if (isNonPolarisImperial(raw)) continue;
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || seen_56.has(key) || fin_keys.has(key)) continue;
      seen_56.add(key);
      let m = imp_meta[key];
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      await resolveAndEmit(
        records, excl, `POL_IMP56_${key.toUpperCase()}`,
        [{ t_start: lib.ts(1856, 1, 1), t_end: lib.ts(1890, 1, 1), geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_56 }],
        df, meta, tables, { allow_remote_polity: Boolean(m.allow_remote), cross_region_key: m.cross_region_key }
      );
    }

    //4. 1890-1917 ADM1
    let src_97 = meta.sources.imperiia_1897;
    let seen_97 = new Set();
    let south_sakh_box = masks.south_sakh_box;
    let sak_full = masks.sak_island;
    for (let i = 0; i < e97.length; i++) {
      let ft = e97[i];
      let p = ft.properties || {};
      let raw = String(p.NAMEENG || "");
      if (isNonPolarisImperial(raw)) continue;
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || seen_97.has(key)) continue;
      seen_97.add(key);
      let m = imp_meta[key];
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      let ivs = [];
      if (key === "sakhalin") {
        let g_pre05 = sak_full || g;
        let g_north = await geomDiff(g_pre05, south_sakh_box);
        ivs.push({ t_start: lib.ts(1890, 1, 1), t_end: lib.ts(1905, 9, 5), geom: g_pre05, name: m.name, endonym: m.endonym, adm_level: 1, source: src_97 });
        if (g_north) ivs.push({ t_start: lib.ts(1905, 9, 5), t_end: lib.ts(1917, 3, 15), geom: g_north, name: "Northern Sakhalin Oblast", endonym: "Сахалинская область", adm_level: 1, source: src_97 });
      } else {
        let iv97 = { t_start: lib.ts(1890, 1, 1), t_end: lib.ts(1917, 3, 15), geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_97 };
        let b97 = lib.GeosFramework.bounds(g);
        if (b97 && (b97[2] - b97[0]) > 180.0) iv97.state_id_override = 5230;
        ivs.push(iv97);
      }
      await resolveAndEmit(
        records, excl, `POL_IMP97_${key.toUpperCase()}`, ivs, df, meta, tables,
        { allow_remote_polity: Boolean(m.allow_remote), is_island: Boolean(m.is_island), cross_region_key: m.cross_region_key }
      );
    }

    //5. 1917-1929 Civil War & Early-Soviet Governorate gap-fill
    let t_cw0 = lib.ts(1917, 3, 15);
    let t_cw1 = lib.ts(1929, 10, 1);
    let excl_cw_subs = (meta.excluded_ohm_substrings || []).map(function (x) { return x.toLowerCase(); });
    let ohm_cw_masks = [];
    let ohm_feats = loadGeojson(OHM_PATH);
    for (let i = 0; i < ohm_feats.length; i++) {
      let ft = ohm_feats[i];
      let p = ft.properties || {};
      let al_s = String(p.admin_level || "");
      let oid_s = String(p.ohm_id || "");
      if (al_s === "3" && oid_s === "2848186") {
        let g_blr3 = await repairAntimeridian(ft.geometry);
        if (g_blr3) ohm_cw_masks.push([lib.ts(1922, 12, 30), lib.ts(1924, 7, 17), g_blr3]);
        continue;
      }
      if (al_s !== "4" && oid_s !== "2957534") continue;
      let nm_chk = `${p.name_en || ""} ${p.name || ""}`.toLowerCase();
      if (excl_cw_subs.some(function (sub) { return nm_chk.includes(sub); })) continue;
      let s0 = parseOhmTs(p.start_date, 1917, false);
      let s1 = parseOhmTs(p.end_date, 2026, true);
      if (s1 <= t_cw0 || s0 >= t_cw1) continue;
      let gohm = await repairAntimeridian(ft.geometry);
      if (gohm) ohm_cw_masks.push([Math.max(t_cw0, s0), Math.min(t_cw1, s1), gohm]);
    }
    let blr26_cw = loadGeojson(path.join(PLATES_DIR, "traced_belarus_1926.geojson"));
    let blr26_gs = [];
    for (let i = 0; i < blr26_cw.length; i++) {
      let gb = await lib.repairGeom(blr26_cw[i].geometry);
      if (gb) blr26_gs.push(gb);
    }
    let blr26_u = await uParts(blr26_gs);
    if (blr26_u) ohm_cw_masks.push([lib.ts(1924, 7, 17), t_cw1, blr26_u]);
    let ukr29_cw = loadGeojson(path.join(PLATES_DIR, "traced_ukraine_1929_1930.geojson"));
    let ukr29_nonmold = [];
    for (let i = 0; i < ukr29_cw.length; i++) {
      let r_uk = String((ukr29_cw[i].properties || {}).name || "");
      let gu = await lib.repairGeom(ukr29_cw[i].geometry);
      if (!gu) continue;
      if (r_uk === "Moldavian ASSR") ohm_cw_masks.push([lib.ts(1924, 10, 12), t_cw1, gu]);
      else ukr29_nonmold.push(gu);
    }
    let ukr29_u = await uParts(ukr29_nonmold);
    if (ukr29_u) ohm_cw_masks.push([lib.ts(1925, 6, 3), t_cw1, ukr29_u]);

    //5b. Early-Soviet RSFSR Autonomous Republics, Autonomous Oblasts & Okrugs (1918-1929, non-overlapping with OHM)
    let assr28_path = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "POLARIS", "_shared", "subadmin", "parsed", "ussr_1928_assr", "ussr_1928_assr.geojson");
    let assr28_specs = {
      "Volga German ASSR": [lib.ts(1918, 10, 19), t_cw1, "VOLGA_GERMAN"],
      "Mari Autonomous Oblast": [lib.ts(1920, 11, 4), t_cw1, "MARI"],
      "Votiak (Udmurt) Autonomous Oblast": [lib.ts(1920, 11, 4), t_cw1, "VOTIAK"],
      "Kalmyk Autonomous Oblast": [lib.ts(1920, 11, 4), t_cw1, "KALMYK"],
      "Komi-Permyak National Okrug": [lib.ts(1925, 2, 26), t_cw1, "KOMI_PERMYAK"],
      "Mordovian Okrug": [lib.ts(1928, 7, 16), t_cw1, "MORDOVIAN"]
    };
    let assr28_feats = loadGeojson(assr28_path);
    let src_assr28 = meta.sources.ussr_1928_assr || meta.sources.ussr_1930;
    for (let i = 0; i < assr28_feats.length; i++) {
      let ft = assr28_feats[i];
      let pr = ft.properties || {};
      let nm_a = cleanText(pr.name || "");
      let spec = assr28_specs[nm_a];
      if (!spec) continue;
      let g_a = await repairAntimeridian(ft.geometry);
      if (!g_a) continue;
      let [ta0, ta1, slug_a] = spec;
      ohm_cw_masks.push([Math.max(t_cw0, ta0), Math.min(t_cw1, ta1), g_a]);
      await resolveAndEmit(
        records, excl, `POL_ASSR28_${slug_a}`,
        [{ t_start: ta0, t_end: ta1, geom: g_a, name: nm_a, endonym: cleanText(pr.endonym || nm_a), adm_level: 1, source: src_assr28 }],
        df, meta, tables, { exclude_state_ids: [7651, 7652, 7653, 7657, 7668] }
      );
    }

    let skip_cw_keys = new Set([
      ...fin_keys,
      "estland", "livland", "courland", "kovno", "bessarabia", "sakhalin",
      "tiflis", "kutais", "kars", "erivan", "elisavetpol", "baku",
      "warsaw", "kalisz", "kielce", "lomza", "lublin", "piotrkow", "plock", "radom", "siedlce", "suwalki"
    ]);
    let seen_cw = new Set();
    let src_cw = meta.sources.civil_war_1920;
    for (let i = 0; i < e97.length; i++) {
      let ft = e97[i];
      let raw = String((ft.properties || {}).NAMEENG || "");
      if (isNonPolarisImperial(raw)) continue;
      let key = canonicalImpKey(raw, tables);
      if (!key || !imp_meta[key] || skip_cw_keys.has(key) || seen_cw.has(key) || key.endsWith("_cong")) continue;
      seen_cw.add(key);
      let m = imp_meta[key];
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      let segs_cw = await splitAndSubtract(g, t_cw0, t_cw1, ohm_cw_masks);
      let is_w_border = key === "volhynia" || key === "vilna";
      let ivs_cw = [];
      let t_c19 = lib.ts(1919, 1, 1);
      let t_c20 = lib.ts(1920, 5, 1);
      let t_riga = lib.ts(1921, 3, 18);
      for (let x = 0; x < segs_cw.length; x++) {
        let [sa, sb, gs] = segs_cw[x];
        let sub_wins = is_w_border
          ? [
            [sa, Math.min(sb, t_c19), 0],
            [Math.max(sa, t_c19), Math.min(sb, t_c20), lib.ts(1919, 7, 1)],
            [Math.max(sa, t_c20), Math.min(sb, t_riga), lib.ts(1920, 11, 20)],
            [Math.max(sa, t_riga), sb, lib.ts(1922, 1, 1)]
          ]
          : [[sa, sb, 0]];
        for (let z = 0; z < sub_wins.length; z++) {
          let [wa, wb, clip_ts] = sub_wins[z];
          if (wb <= wa) continue;
          let gw = clip_ts ? await clipToPolitiesAtTs(gs, df, clip_ts, [7076, 7056, 6992, 7113, 7150]) : gs;
          if (!gw || (await lib.approxKm2(gw)) < 25.0) continue;
          let ivc = { t_start: wa, t_end: wb, geom: gw, name: m.name, endonym: m.endonym, adm_level: 1, source: src_cw };
          let bs = lib.GeosFramework.bounds(gw);
          if (bs && (bs[2] - bs[0]) > 180.0) ivc.allow_remote = true;
          ivs_cw.push(ivc);
        }
      }
      if (ivs_cw.length > 0) {
        let excl_cw = is_w_border ? [7651, 7652, 7653, 7657, 7668, 7051, 7045, 7120, 6650] : [7651, 7652, 7653, 7657, 7668];
        await resolveAndEmit(
          records, excl, `POL_CW20_${key.toUpperCase()}`, ivs_cw, df, meta, tables,
          { allow_remote_polity: Boolean(m.allow_remote), exclude_state_ids: excl_cw }
        );
      }
    }
  };

  /**
   * Extracts USSR Union Republics (ADM1), Early Soviet traced plates (1924-1953), and OHM eras.
   * @alias polaris.imperial_soviet.extractSovietAndTracedPlates
   *
   * @returns {Promise<Array<Set<string>>>} `[ohm_soviet_names, ohm_post91_names]`
   */
  let extractSovietAndTracedPlates = async function (arg0_records, arg1_excl, arg2_df, arg3_meta, arg4_tables, arg5_masks) {
    //Convert from parameters
    let df = arg2_df;
    let excl = arg1_excl;
    let masks = arg5_masks;
    let meta = arg3_meta;
    let records = arg0_records;
    let tables = arg4_tables;

    //Declare local instance variables
    let excl_subs = (meta.excluded_ohm_substrings || []).map(function (x) { return x.toLowerCase(); });
    let ohm_feats = loadGeojson(OHM_PATH);
    let ohm_by_oid = {};
    for (let i = 0; i < ohm_feats.length; i++) {
      let oid_s = String((ohm_feats[i].properties || {}).ohm_id || "");
      ohm_by_oid[oid_s] = await repairAntimeridian(ohm_feats[i].geometry);
    }
    let ohm_fixes = meta.ohm_fixes || {};
    let rep_meta = meta.soviet_republics_meta || {};
    let src_ohm = meta.sources.ohm;

    //1. Soviet Union Republics (ADM1 under USSR #7150)
    let rep_groups = {};
    let skip_reps = new Set(["Russian SFSR", "Ukrainian SSR"]);
    for (let i = 0; i < ohm_feats.length; i++) {
      let ft = ohm_feats[i];
      let p = ft.properties || {};
      if (String(p.admin_level || "") !== "3") continue;
      let raw_en = cleanText(p.name_en || p.name || "");
      let oid_r = String(p.ohm_id || "");
      if (raw_en === "Republic of Moldova" && oid_r === "2694778") raw_en = "Moldavian SSR";
      if (!rep_meta[raw_en]) continue;
      let t0 = Math.max(lib.ts(1922, 12, 30), parseOhmTs(p.start_date, 1922, false));
      let t1_cap = (oid_r === "2694778") ? lib.ts(1991, 8, 27) : lib.ts(1991, 12, 26);
      let t1 = Math.min(t1_cap, parseOhmTs(p.end_date, 1991, true));
      if (oid_r === "2848186") t1 = Math.max(t1, lib.ts(1939, 12, 4));
      if (t1 <= t0) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      let m = rep_meta[raw_en];
      if (!rep_groups[m.name]) rep_groups[m.name] = [];
      rep_groups[m.name].push([t0, t1, g, m, oid_r]);
    }

    let rep_names = Object.keys(rep_groups).sort();
    for (let i = 0; i < rep_names.length; i++) {
      let r_name = rep_names[i];
      if (skip_reps.has(r_name)) continue;
      let items = rep_groups[r_name].slice().sort(function (a, b) { return a[0] - b[0]; });
      let ivs = [];
      if (r_name === "Byelorussian SSR") {
        let blr_br = [[lib.ts(1922, 12, 30), lib.ts(1924, 7, 17)], [lib.ts(1930, 7, 26), lib.ts(1939, 12, 4)]];
        let base_it = items.find(function (x) { return x[4] === "2848186"; }) || items[0];
        let [t0, t1, g, m] = base_it;
        for (let b = 0; b < blr_br.length; b++) {
          let b0 = Math.max(t0, blr_br[b][0]);
          let b1 = Math.min(t1, blr_br[b][1]);
          if (b1 > b0) ivs.push({ t_start: b0, t_end: b1, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ohm, allow_large_constituent: true });
        }
      } else {
        for (let x = 0; x < items.length; x++) {
          let [t0, t1, g, m] = items[x];
          if (ivs.length > 0 && t0 < ivs[ivs.length - 1].t_end) {
            if (t1 <= ivs[ivs.length - 1].t_end) continue;
            t0 = ivs[ivs.length - 1].t_end;
          }
          if (t1 <= t0) continue;
          let iv_rep = {
            t_start: t0, t_end: t1, geom: g, name: m.name, endonym: m.endonym,
            adm_level: 1, source: src_ohm, allow_large_constituent: true
          };
          if (r_name === "Russian SFSR") iv_rep.state_id_override = 7150;
          if (r_name === "Latvian SSR") {
            let t_lv_occ0 = lib.ts(1941, 7, 10);
            let t_lv_occ1 = lib.ts(1944, 7, 18);
            if (t0 < t_lv_occ1 && t1 > t_lv_occ0) {
              if (t0 < t_lv_occ0) ivs.push(Object.assign({}, iv_rep, { t_end: t_lv_occ0 }));
              if (t1 > t_lv_occ1) ivs.push(Object.assign({}, iv_rep, { t_start: t_lv_occ1 }));
              continue;
            }
          }
          if (items[x][4] === "2852352" && ohm_by_oid["2959346"] && t1 > lib.ts(1945, 1, 16)) {
            let t_kf45 = lib.ts(1945, 1, 16);
            if (t0 < t_kf45) ivs.push(Object.assign({}, iv_rep, { t_end: t_kf45 }));
            let g_kf_rem = await geomDiff(g, ohm_by_oid["2959346"]);
            ivs.push(Object.assign({}, iv_rep, { t_start: Math.max(t0, t_kf45), geom: g_kf_rem || g }));
          } else {
            ivs.push(iv_rep);
          }
        }
      }
      if (ivs.length > 0) {
        let slug = r_name.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
        await resolveAndEmit(
          records, excl, `POL_USSR_REP_${slug}`, ivs, df, meta, tables,
          {
            allow_large_constituent: true,
            allow_remote_polity: Boolean(items[0][3].allow_remote),
            exclude_state_ids: [7654, 7656, 7657, 7668, 7669, 7651, 7652, 7653]
          }
        );
      }
    }

    //2. Traced Early Soviet Plates with seam closure
    let closePlateSeams = async function (arg0_entries, arg1_buf_deg, arg2_excl_geom) {
      let valid_entries = [];
      let base_geoms = [];
      for (let i = 0; i < arg0_entries.length; i++) {
        let g = await lib.repairGeom(arg0_entries[i].geom);
        if (g) {
          valid_entries.push(Object.assign({}, arg0_entries[i], { geom: g }));
          base_geoms.push(g);
        }
      }
      if (valid_entries.length === 0) return valid_entries;
      let raw_u = await uParts(base_geoms);
      let outer_u = raw_u ? await lib.GeosFramework.buffer(raw_u, arg1_buf_deg) : null;
      if (outer_u && arg2_excl_geom) outer_u = await geomDiff(outer_u, arg2_excl_geom);
      let slivers = (outer_u && raw_u) ? await geomDiff(outer_u, raw_u) : null;
      if (!slivers || (await lib.approxKm2(slivers)) < 5.0) return valid_entries;

      let rem_sliv = slivers;
      for (let i = 0; i < valid_entries.length; i++) {
        if (!rem_sliv) break;
        let bg = await lib.GeosFramework.buffer(valid_entries[i].geom, arg1_buf_deg);
        let grab = bg ? await lib.GeosFramework.intersection(bg, rem_sliv) : null;
        if (grab) {
          grab = await lib.repairGeom(grab);
          if (grab) {
            valid_entries[i].geom = await uParts([valid_entries[i].geom, grab]) || valid_entries[i].geom;
            rem_sliv = await geomDiff(rem_sliv, grab);
          }
        }
      }
      //Return statement
      return valid_entries;
    };

    let blr26 = loadGeojson(path.join(PLATES_DIR, "traced_belarus_1926.geojson"));
    let blr26_entries = [];
    for (let i = 0; i < blr26.length; i++) {
      let m = meta.belarus_1926_meta[String((blr26[i].properties || {}).name || "")];
      if (m) blr26_entries.push({ idx: i, m: m, geom: blr26[i].geometry });
    }
    let ohm_in26_u = await uParts([ohm_by_oid["2959093"], ohm_by_oid["2958439"], ohm_by_oid["2959143"], ohm_by_oid["2854339"]].filter(Boolean));
    blr26_entries = await closePlateSeams(blr26_entries, 0.06, ohm_in26_u);
    let blr26_u_s = await uParts(blr26_entries.map(function (e) { return e.geom; }));
    for (let i = 0; i < blr26_entries.length; i++) {
      let e = blr26_entries[i];
      await resolveAndEmit(
        records, excl, `POL_BLR26_${String(e.idx + 1).padStart(2, "0")}`,
        [{ t_start: lib.ts(1924, 7, 17), t_end: lib.ts(1930, 7, 26), geom: e.geom, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.belarus_1926 }],
        df, meta, tables
      );
    }

    let ukr29 = loadGeojson(path.join(PLATES_DIR, "traced_ukraine_1929_1930.geojson"));
    let ukr29_entries = [];
    for (let i = 0; i < ukr29.length; i++) {
      let raw = String((ukr29[i].properties || {}).name || "");
      let m = meta.ukraine_1929_meta[raw];
      if (m) ukr29_entries.push({ idx: i, raw: raw, m: m, geom: ukr29[i].geometry });
    }
    ukr29_entries = await closePlateSeams(ukr29_entries, 0.25, blr26_u_s);
    let mold_assr_7150 = null;
    for (let i = 0; i < ukr29_entries.length; i++) {
      let e = ukr29_entries[i];
      let t0 = (e.raw === "Moldavian ASSR") ? lib.ts(1924, 10, 12) : lib.ts(1925, 6, 3);
      let t1 = (e.raw === "Moldavian ASSR") ? lib.ts(1940, 8, 2) : lib.ts(1930, 9, 15);
      let geom_uk = e.geom;
      let opts_uk = {};
      if (e.raw === "Moldavian ASSR") {
        mold_assr_7150 = await clipToPolitiesAtTs(e.geom, df, lib.ts(1930, 7, 1), [7150]) || e.geom;
        geom_uk = mold_assr_7150;
        opts_uk = { exclude_state_ids: [6650] };
      }
      await resolveAndEmit(
        records, excl, `POL_UKR29_${String(e.idx + 1).padStart(2, "0")}`,
        [{ t_start: t0, t_end: t1, geom: geom_uk, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.ukraine_1929 }],
        df, meta, tables, opts_uk
      );
    }

    let u30_feats = loadGeojson(path.join(PLATES_DIR, "traced_europe_ussr_1930.geojson"));
    let u30_by_raw = {};
    for (let i = 0; i < u30_feats.length; i++) {
      let ft = u30_feats[i];
      let raw = String((ft.properties || {}).name || "");
      if (raw) u30_by_raw[raw] = await lib.repairGeom(ft.geometry);
    }
    let u30_patch_map = {
      "Moscow Oblast": u30_by_raw["Moscow Oblast"],
      "Ivanovo Industrial Oblast": u30_by_raw["Ivanovo Industrial Oblast"],
      "Middle Volga Krai": await uParts([u30_by_raw["Middle Volga Krai"], u30_by_raw["Mordovian AO"]]),
      "North Caucasus Krai": u30_by_raw["North Caucasus Krai"],
      "Leningrad Oblast": u30_by_raw["Leningrad Oblast"],
      "Ural Oblast": u30_by_raw["Ural Oblast"],
      "Tatar ASSR": u30_by_raw["Tatar ASSR"]
    };

    let t_1930 = lib.ts(1930, 7, 1);
    let ohm_active_30 = [];
    let ohm_active_30_list = [];
    for (let i = 0; i < ohm_feats.length; i++) {
      let p = ohm_feats[i].properties || {};
      if (String(p.admin_level || "") !== "4") continue;
      if (parseOhmTs(p.start_date, 1700, false) <= t_1930 && t_1930 <= parseOhmTs(p.end_date, 2026, true)) {
        let nm30 = cleanText(p.name_en || p.name || "");
        let g_o30 = ohm_by_oid[String(p.ohm_id || "")];
        if (g_o30) ohm_active_30_list.push([nm30, g_o30]);
        if (!["Northern Krai", "Nizhny Novgorod Krai", "Komi-Zyryan Autonomous Oblast"].includes(nm30)) {
          if (g_o30) ohm_active_30.push(g_o30);
        }
      }
    }
    let tver_gap_30 = ohm_by_oid["2958542"] ? await geomDiff(ohm_by_oid["2958542"], await uParts(ohm_active_30)) : null;
    let nk_excl = await uParts(ohm_active_30.concat(Object.values(u30_patch_map), [
      u30_by_raw["Karelian ASSR"], u30_by_raw["Nizhny Novgorod Krai"], u30_by_raw["Udmurt (Votyak) AO"], u30_by_raw["Chuvash ASSR"]
    ]));
    let nk_extra = await uParts([ohm_by_oid["2958247"], ohm_by_oid["2959142"], ohm_by_oid["2958245"]]);
    if (nk_extra && nk_excl) nk_extra = await geomDiff(nk_extra, nk_excl);
    let g_nk_30 = await uParts([u30_by_raw["Northern Krai"], u30_by_raw["Nenets National Okrug"], u30_by_raw["Komi (Zyryan) AO"], nk_extra]);
    if (g_nk_30 && ohm_by_oid["2852351"]) g_nk_30 = await geomDiff(g_nk_30, ohm_by_oid["2852351"]) || g_nk_30;

    let nn_excl = await uParts(ohm_active_30.concat(Object.values(u30_patch_map), [
      u30_by_raw["Karelian ASSR"], g_nk_30, u30_by_raw["Chuvash ASSR"]
    ]));
    let nn_extra = await uParts([ohm_by_oid["2959138"], ohm_by_oid["2959137"], ohm_by_oid["2959560"]]);
    if (nn_extra && nn_excl) nn_extra = await geomDiff(nn_extra, nn_excl);
    let g_nn_30 = await uParts([u30_by_raw["Nizhny Novgorod Krai"], u30_by_raw["Udmurt (Votyak) AO"], nn_extra]);

    let u30_keep_l1 = new Set(["Northern Krai", "Nizhny Novgorod Krai"]);
    let u30_skip_l2 = new Set(["Kalmyk AO"]);
    for (let i = 0; i < u30_feats.length; i++) {
      let ft = u30_feats[i];
      let raw = String((ft.properties || {}).name || "");
      let m = meta.europe_ussr_1930_meta[raw];
      if (!m) continue;
      let adm_l = (parseInt(m.adm_level !== undefined ? m.adm_level : 2, 10) === 3) ? 2 : 1;
      if (adm_l === 1 && !u30_keep_l1.has(raw)) continue;
      if (adm_l === 2 && u30_skip_l2.has(raw)) continue;
      let g30 = await lib.repairGeom(ft.geometry);
      if (raw === "Northern Krai" && g_nk_30) g30 = g_nk_30;
      else if (raw === "Nizhny Novgorod Krai" && g_nn_30) g30 = g_nn_30;
      if (adm_l === 1 && g30) {
        let gc30 = await clipToLand(g30, masks.pre45_tree, masks.pre45_geoms, masks.pre45_prep);
        if (gc30) g30 = gc30;
      }
      await resolveAndEmit(
        records, excl, `POL_USSR30_${String(i + 1).padStart(2, "0")}`,
        [{ t_start: lib.ts(1929, 10, 1), t_end: lib.ts(1934, 1, 17), geom: g30, name: m.name, endonym: m.endonym, adm_level: adm_l, source: meta.sources.ussr_1930 }],
        df, meta, tables, { allow_remote_polity: Boolean(m.allow_remote) }
      );
    }

    let blr_neigh_40 = await uParts([ohm_by_oid["2960465"], ohm_by_oid["2960595"], ohm_by_oid["2960633"], ohm_by_oid["2959093"]].filter(Boolean));
    let blr40 = loadGeojson(path.join(PLATES_DIR, "traced_belarus_1940.geojson"));
    let blr40_entries = [];
    for (let i = 0; i < blr40.length; i++) {
      let m = meta.belarus_oblast_meta[String((blr40[i].properties || {}).name || "")];
      if (m) blr40_entries.push({ idx: i, m: m, geom: blr40[i].geometry });
    }
    blr40_entries = await closePlateSeams(blr40_entries, 0.06, blr_neigh_40);
    let blr40_occ_names = new Set(["Belostok Oblast", "Brest Oblast", "Pinsk Oblast", "Baranavichy Oblast", "Baranovichi Oblast", "Vileyka Oblast"]);
    let t_b44_start = lib.ts(1944, 1, 1);
    let t_b44_end = lib.ts(1944, 9, 20);
    let blr44_cut_set = new Set([t_b44_start, t_b44_end]);
    let base_ivs = (df && df._base && Array.isArray(df._base.intervals)) ? df._base.intervals : [];
    for (let i = 0; i < base_ivs.length; i++) {
      let iv = base_ivs[i];
      let sid = parseInt(iv.state_id, 10);
      if (sid !== 7150 && sid !== 6607 && sid !== 7266) continue;
      if (iv.t_start > t_b44_start && iv.t_start < t_b44_end) blr44_cut_set.add(iv.t_start);
      if (iv.t_end > t_b44_start && iv.t_end < t_b44_end) blr44_cut_set.add(iv.t_end);
    }
    let blr44_cuts = Array.from(blr44_cut_set).sort(function (a, b) { return a - b; });
    for (let i = 0; i < blr40_entries.length; i++) {
      let e = blr40_entries[i];
      let blr_spans = [];
      if (blr40_occ_names.has(e.m.name)) {
        blr_spans.push({ t_start: lib.ts(1939, 12, 4), t_end: lib.ts(1941, 7, 1), geom: e.geom, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.belarus_1940 });
        for (let x = 0; x < blr44_cuts.length - 1; x++) {
          let sa = blr44_cuts[x];
          let sb = blr44_cuts[x + 1];
          if (sb <= sa) continue;
          let mid = Math.floor((sa + sb)/2);
          let g_sov = await clipToPolitiesAtTs(e.geom, df, mid, [7150]);
          if (!g_sov || (await lib.approxKm2(g_sov)) < 25.0) continue;
          let prev = blr_spans.length > 1 ? blr_spans[blr_spans.length - 1] : null;
          if (prev && prev.t_end === sa && !(await lib.sc.isGeomMateriallyChanged(prev.geom, g_sov, 0.005, 5.0))) {
            prev.t_end = sb;
          } else {
            blr_spans.push({ t_start: sa, t_end: sb, geom: g_sov, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.belarus_1940 });
          }
        }
      } else {
        blr_spans.push({ t_start: lib.ts(1939, 12, 4), t_end: t_b44_end, geom: e.geom, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.belarus_1940 });
      }
      await resolveAndEmit(
        records, excl, `POL_BLR40_${String(e.idx + 1).padStart(2, "0")}`,
        blr_spans,
        df, meta, tables
      );
    }

    let blr_neigh_45 = await uParts(["2959781", "2958534", "2959784", "2958541", "2959093"].map(function (id) { return ohm_by_oid[id]; }).filter(Boolean));
    let blr45 = loadGeojson(path.join(PLATES_DIR, "traced_belarus_1945_1953.geojson"));
    let blr45_entries = [];
    for (let i = 0; i < blr45.length; i++) {
      let m = meta.belarus_oblast_meta[String((blr45[i].properties || {}).name || "")];
      if (m) {
        let gb45 = await lib.repairGeom(blr45[i].geometry);
        if (gb45 && blr_neigh_45) gb45 = await geomDiff(gb45, blr_neigh_45) || gb45;
        if (gb45) blr45_entries.push({ idx: i, m: m, geom: gb45 });
      }
    }
    blr45_entries = await closePlateSeams(blr45_entries, 0.06, blr_neigh_45);
    for (let i = 0; i < blr45_entries.length; i++) {
      let e = blr45_entries[i];
      await resolveAndEmit(
        records, excl, `POL_BLR45_${String(e.idx + 1).padStart(2, "0")}`,
        [{ t_start: lib.ts(1944, 9, 20), t_end: lib.ts(1954, 1, 8), geom: e.geom, name: e.m.name, endonym: e.m.endonym, adm_level: 1, source: meta.sources.belarus_1945 }],
        df, meta, tables
      );
    }

    //3. OHM L3/L4/L5 historical & Soviet divisions
    let ohm_post91_names = new Set();
    let ohm_soviet_names = new Set();
    let ohm_grouped = {};
    let post91_aliases = meta.post91_canonical_aliases || {};
    let het_feats_ohm = loadGeojson(path.join(HIST_LAYERS, "cossack_hetmanate_1649.geojson"));
    let het_geom_ohm = (het_feats_ohm.length > 0) ? await lib.repairGeom(het_feats_ohm[0].geometry) : null;
    let ussr_ao_kw = [
      "taymyr", "evenk", "khanty-mansi", "yamalo-nenets", "nenets", "komi-permyak",
      "ust-orda", "agin-buryat", "koryak", "chukotka", "jewish autonomous",
      "adygey", "adygeya", "karachay", "cherkess", "khakas", "oyrot", "gorno-altai"
    ];
    let g_chita_tb = ohm_by_oid["2958007"];
    let g_amur_tb = ohm_by_oid["2890412"];
    let tb_excl_26 = await uParts([ohm_by_oid["2958556"], ohm_by_oid["2957787"], ohm_by_oid["2957537"]]);
    let tb_excl_30 = await uParts([g_chita_tb, ohm_by_oid["2957537"]]);
    let tb_fill_26 = (g_chita_tb && g_amur_tb && tb_excl_26) ? await geomDiff(await uParts([g_chita_tb, g_amur_tb]), tb_excl_26) : null;
    let tb_fill_30 = (g_amur_tb && tb_excl_30) ? await geomDiff(g_amur_tb, tb_excl_30) : null;

    let skip_ohm_ids = new Set(["2697949", "2697950", "2697951", "2697952", "2697953", "2697954", "2697960", "2697961"]);
    let keep_l3_oids = new Set(["2692525", "2849497", "2849499", "2692681", "2958014", "2851295", "2957539", "2957788", "2958151", "2958157", "2958383", "2958520"]);
    let primary_pre1708_oids = new Set([
      "2692525", "2851889", "2849497", "2849499", "2692681", "2743089", "2693545",
      "2692530", "2692531", "2696426", "2696427", "2696428", "2696429", "2696430",
      "2696431", "2743088", "2743090", "2851890"
    ]);
    let remote_kws = [
      "yakut", "sakha", "chukot", "kamchat", "magadan", "sakhalin", "kaliningrad",
      "murmansk", "arkhangelsk", "nenets", "yamal", "krasnoyarsk", "taymyr", "evenk",
      "khabarovsk", "primorsky", "amur", "far eastern", "siberian", "koryak"
    ];
    let ukr_kws = tables.ukr_kws || [];
    let ao_parent_map = tables.ao_parent_map || {};

    let pushOhmGrp = function (arg0_era, arg1_adm, arg2_grp, arg3_item) {
      let gk = `${arg0_era}|${arg1_adm}|${arg2_grp}`;
      if (!ohm_grouped[gk]) ohm_grouped[gk] = [];
      ohm_grouped[gk].push(arg3_item);
    };

    for (let i = 0; i < ohm_feats.length; i++) {
      let ft = ohm_feats[i];
      let p = ft.properties || {};
      let al_str = String(p.admin_level || "");
      if (!["3", "4", "5"].includes(al_str)) continue;
      let oid = String(p.ohm_id || "");
      if (skip_ohm_ids.has(oid)) continue;
      let raw_en = cleanText(p.name_en || p.name || "");
      let raw_nl = cleanText(p.name || p.name_en || "");
      if (ohm_fixes[oid]) {
        raw_en = ohm_fixes[oid].name;
        raw_nl = ohm_fixes[oid].endonym;
      }
      if (raw_en.toLowerCase() === "omsk autonomous oblast") {
        raw_en = "Omsk Oblast";
        raw_nl = "Омская область";
      }
      let low_comb = `${raw_en} ${raw_nl}`.toLowerCase().split("ţ").join("ț");
      if (excl_subs.some(function (sub) { return low_comb.includes(sub); })) continue;
      if (al_str === "3" && !keep_l3_oids.has(oid)) continue;

      let t0 = parseOhmTs(p.start_date, 1700, false);
      let t1 = parseOhmTs(p.end_date, 2026, true);
      if (oid === "2854279") t0 = Math.max(t0, lib.ts(1775, 11, 7));
      else if (oid === "2958555") t1 = Math.max(t1, lib.ts(1936, 12, 5));
      else if (oid === "2854336" || oid === "2854338") t1 = Math.min(t1, lib.ts(1925, 6, 3));
      else if (oid === "2696488") t0 = Math.min(t0, lib.ts(1932, 10, 15));
      else if (oid === "2960465" || oid === "2960633") t1 = lib.ts(1941, 6, 22);
      else if (oid === "2960595" || oid === "2960631") t0 = Math.max(t0, lib.ts(1944, 4, 15));
      if (t1 <= t0) continue;

      let yr0 = lib.uf_time.tsToDate(t0)[0];
      let yr1 = lib.uf_time.tsToDate(t1)[0];
      if (yr0 >= 1708 && yr1 <= 1727 && al_str === "4") continue;
      if (yr0 >= 1708 && yr0 < 1727 && yr1 > 1727) t0 = lib.ts(1727, 1, 1);

      let t_imp0 = lib.ts(1815, 6, 9);
      let t_imp1 = lib.ts(1917, 11, 7);
      let base_spans = [];
      if ((al_str === "4" || al_str === "5") && t0 < t_imp1 && t1 > t_imp0) {
        if (t0 < t_imp0) base_spans.push([t0, t_imp0]);
        if (t1 > lib.ts(1918, 6, 1)) base_spans.push([t_imp1, t1]);
      } else {
        base_spans.push([t0, t1]);
      }

      let is_plc_voiv = ["voivodeship", "wojew", "tarnopol", "brac", "vilnius", "trakai", "samogitia", "belz", "ruthenian"].some(function (k) { return low_comb.includes(k); });
      let cleaned_spans = [];
      for (let x = 0; x < base_spans.length; x++) {
        let [sp0, sp1] = base_spans[x];
        if (sp1 <= lib.ts(1708, 12, 29) && sp0 >= lib.ts(1547, 1, 16) && !primary_pre1708_oids.has(oid)) continue;
        if ((al_str === "4" || al_str === "5") && !is_plc_voiv) {
          let t1775 = lib.ts(1775, 11, 7);
          let t1815 = lib.ts(1815, 6, 9);
          if (sp0 >= t1775 && sp1 <= t1815) continue;
          if (sp0 < t1775 && t1775 < sp1 && sp1 <= t1815) sp1 = t1775;
          else if (sp0 >= t1775 && sp0 < t1815 && t1815 < sp1) sp0 = t1815;
        }
        if (sp1 > sp0) cleaned_spans.push([sp0, sp1]);
      }
      if (cleaned_spans.length === 0) continue;

      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      if (oid === "2854617") {
        let vor_ext = masks.voronezh_1727_ext;
        let cov_27 = masks.petrine_1727_cover;
        if (vor_ext) {
          let rem_27 = cov_27 ? await geomDiff(vor_ext, cov_27) : vor_ext;
          if (rem_27) g = await uParts([g, rem_27]) || g;
        }
      }

      let is_remote = remote_kws.some(function (k) { return low_comb.includes(k); });
      let is_ukr_ohm = ukr_kws.some(function (k) { return low_comb.includes(k); });
      let t_ussr_start = lib.ts(1922, 12, 30);
      let t_ussr_end = is_ukr_ohm ? lib.ts(1991, 8, 24) : lib.ts(1991, 12, 12);
      let is_ao_sub = al_str === "5" || ussr_ao_kw.some(function (k) { return low_comb.includes(k); });
      let sub_segs = [];

      for (let x = 0; x < cleaned_spans.length; x++) {
        let [sp0, sp1] = cleaned_spans[x];
        if (sp0 === lib.ts(1991, 12, 26) && !is_ukr_ohm) sp0 = t_ussr_end;
        if (sp0 < t_ussr_start && sp1 > t_ussr_start) {
          sub_segs.push(["PRE22", sp0, t_ussr_start, 1]);
          sp0 = t_ussr_start;
        }
        if (sp0 < t_ussr_end && sp1 > t_ussr_end) {
          sub_segs.push(["USSR", sp0, t_ussr_end, is_ao_sub ? 2 : 1]);
          sub_segs.push(["POST91", t_ussr_end, sp1, 1]);
        } else if (sp1 <= t_ussr_start) {
          sub_segs.push(["PRE22", sp0, sp1, 1]);
        } else if (sp0 >= t_ussr_end) {
          sub_segs.push(["POST91", sp0, sp1, 1]);
        } else {
          sub_segs.push(["USSR", sp0, sp1, is_ao_sub ? 2 : 1]);
        }
      }

      for (let x = 0; x < sub_segs.length; x++) {
        let [era_tag, s0, s1, adm_l] = sub_segs[x];
        if (s1 <= s0) continue;
        if (oid === "2958244" && s0 < lib.ts(1934, 1, 17) && s1 > lib.ts(1929, 10, 1)) {
          if (s0 < lib.ts(1929, 10, 1)) {
            pushOhmGrp(era_tag, adm_l, raw_en, [s0, lib.ts(1929, 10, 1), g, raw_en, raw_nl, is_remote, null]);
          }
          if (s1 > lib.ts(1934, 1, 17)) s0 = lib.ts(1934, 1, 17);
          else continue;
        }
        let seg_en = raw_en;
        let seg_nl = raw_nl;
        let grp_name = raw_en;
        if (era_tag === "USSR") {
          ohm_soviet_names.add(seg_en.toLowerCase());
        } else if (era_tag === "POST91") {
          let dash_norm = seg_en.toLowerCase().split("—").join("-").split("–").join("-");
          let norm_key = dash_norm.replace(/\s*-\s*/g, " - ").replace("okrug - yugra", "okrug-yugra").replace("ossetia - alania", "ossetia-alania");
          if (norm_key.includes("checheno-ingush")) continue;
          let alias = post91_aliases[norm_key] || post91_aliases[dash_norm];
          if (alias) {
            grp_name = alias.name;
            seg_en = alias.display_name || alias.name;
            seg_nl = alias.endonym;
          }
          ohm_post91_names.add(grp_name.toLowerCase());
        }

        let is_non_rub = ["estoni", "latvi", "lithu", "moldav", "moldov", "karelo-finn"].some(function (b) { return low_comb.includes(b); });
        let seg_g = g;
        if (era_tag === "USSR" && oid === "2959786" && ohm_by_oid["2958531"]) {
          seg_g = await geomDiff(seg_g, ohm_by_oid["2958531"]) || seg_g;
        }
        if (oid === "2692681" && het_geom_ohm && s0 < lib.ts(1764, 11, 21) && s1 > lib.ts(1654, 1, 18)) {
          if (s0 < lib.ts(1654, 1, 18)) pushOhmGrp(era_tag, adm_l, grp_name, [s0, lib.ts(1654, 1, 18), seg_g, seg_en, seg_nl, is_remote, null]);
          let g_sich_rem = await geomDiff(seg_g, het_geom_ohm);
          if (!g_sich_rem || (await lib.approxKm2(g_sich_rem)) < 500.0) continue;
          s0 = Math.max(s0, lib.ts(1654, 1, 18));
          seg_g = g_sich_rem;
        }
        if (!is_non_rub && (era_tag === "POST91" || (era_tag === "USSR" && s0 >= lib.ts(1945, 8, 15)))) {
          let gc = await clipToLand(seg_g, masks.all_tree, masks.all_geoms, masks.all_prep);
          if (!gc) continue;
          seg_g = gc;
        } else if (!is_non_rub && era_tag === "USSR" && is_remote) {
          let gc = await clipToLand(seg_g, masks.pre45_tree, masks.pre45_geoms, masks.pre45_prep);
          if (gc) seg_g = gc;
        }

        let crk = (meta.cross_region_keys || {})[grp_name.toLowerCase()];
        let t_p0 = lib.ts(1929, 10, 1);
        let t_p1 = lib.ts(1934, 1, 17);
        let t_tb = lib.ts(1930, 7, 30);
        if (era_tag === "PRE22" && oid === "2696487" && s1 > lib.ts(1919, 1, 1)) {
          let t_v19 = lib.ts(1919, 1, 1);
          let t_v20 = lib.ts(1920, 5, 1);
          if (s0 < t_v19) pushOhmGrp(era_tag, adm_l, grp_name, [s0, t_v19, seg_g, seg_en, seg_nl, is_remote, crk]);
          for (let [va, vb, vt] of [[Math.max(s0, t_v19), Math.min(s1, t_v20), lib.ts(1919, 7, 1)], [Math.max(s0, t_v20), s1, lib.ts(1920, 11, 20)]]) {
            if (vb <= va) continue;
            let gv = await clipToPolitiesAtTs(seg_g, df, vt, [7076, 7056, 6992, 7113, 7150]);
            if (gv && (await lib.approxKm2(gv)) >= 25.0) pushOhmGrp(era_tag, adm_l, grp_name, [va, vb, gv, seg_en, seg_nl, is_remote, crk]);
          }
        } else if (era_tag === "USSR" && adm_l === 1 && oid === "2958171") {
          if (s0 < t_tb) {
            let g_fe0 = tb_fill_26 ? (await uParts([seg_g, tb_fill_26]) || seg_g) : seg_g;
            let gc0 = await clipToLand(g_fe0, masks.pre45_tree, masks.pre45_geoms, masks.pre45_prep);
            pushOhmGrp(era_tag, adm_l, grp_name, [s0, Math.min(s1, t_tb), gc0 || g_fe0, seg_en, seg_nl, is_remote, crk]);
          }
          if (s1 > t_tb) {
            let g_fe1 = tb_fill_30 ? (await uParts([seg_g, tb_fill_30]) || seg_g) : seg_g;
            let gc1 = await clipToLand(g_fe1, masks.pre45_tree, masks.pre45_geoms, masks.pre45_prep);
            pushOhmGrp(era_tag, adm_l, grp_name, [Math.max(s0, t_tb), s1, gc1 || g_fe1, seg_en, seg_nl, is_remote, crk]);
          }
        } else if (era_tag === "USSR" && adm_l === 1 && u30_patch_map[grp_name] && s0 < t_p1 && s1 > t_p0) {
          let other_30_u = await uParts(ohm_active_30_list.filter(function (x) { return x[0] !== grp_name; }).map(function (x) { return x[1]; }));
          let patch_30 = other_30_u ? (await geomDiff(u30_patch_map[grp_name], other_30_u)) : u30_patch_map[grp_name];
          let g_up = patch_30 ? (await uParts([seg_g, patch_30]) || seg_g) : seg_g;
          let a0 = Math.max(s0, t_p0);
          let a1 = Math.min(s1, t_p1);
          let t_kal = lib.ts(1935, 1, 29);
          if (s0 < t_p0) pushOhmGrp(era_tag, adm_l, grp_name, [s0, t_p0, seg_g, seg_en, seg_nl, is_remote, crk]);
          if (grp_name === "Moscow Oblast" && tver_gap_30 && a0 < t_kal && a1 > t_kal) {
            let g_up_tv = await uParts([g_up, tver_gap_30]) || g_up;
            pushOhmGrp(era_tag, adm_l, grp_name, [a0, t_kal, g_up_tv, seg_en, seg_nl, is_remote, crk]);
            pushOhmGrp(era_tag, adm_l, grp_name, [t_kal, a1, g_up, seg_en, seg_nl, is_remote, crk]);
          } else {
            pushOhmGrp(era_tag, adm_l, grp_name, [a0, a1, (grp_name === "Moscow Oblast" && tver_gap_30 && a1 <= t_kal) ? (await uParts([g_up, tver_gap_30]) || g_up) : g_up, seg_en, seg_nl, is_remote, crk]);
          }
          if (s1 > t_p1) pushOhmGrp(era_tag, adm_l, grp_name, [t_p1, s1, seg_g, seg_en, seg_nl, is_remote, crk]);
        } else if (era_tag === "USSR" && adm_l === 1 && oid === "2696488" && ohm_by_oid["2696489"]) {
          let t_sumy = lib.ts(1939, 1, 10);
          let ch_ex = await uParts([ohm_by_oid["2696493"], ohm_by_oid["2960349"], ohm_by_oid["2960354"]].filter(Boolean));
          let sumy_rem = ch_ex ? await geomDiff(ohm_by_oid["2696489"], ch_ex) : ohm_by_oid["2696489"];
          if (s0 < t_sumy && sumy_rem) {
            let g_ch_pre = await uParts([seg_g, sumy_rem]) || seg_g;
            pushOhmGrp(era_tag, adm_l, grp_name, [s0, Math.min(s1, t_sumy), g_ch_pre, seg_en, seg_nl, is_remote, crk]);
          }
          if (s1 > t_sumy) pushOhmGrp(era_tag, adm_l, grp_name, [Math.max(s0, t_sumy), s1, seg_g, seg_en, seg_nl, is_remote, crk]);
        } else if (era_tag === "USSR" && adm_l === 1 && oid === "2960417" && ohm_by_oid["2960355"] && ohm_by_oid["2960369"]) {
          let t_myk = lib.ts(1937, 9, 22);
          let t_kir = lib.ts(1939, 1, 10);
          let t_md40 = lib.ts(1940, 8, 2);
          let od_ex = await uParts([ohm_by_oid["2960364"], ohm_by_oid["2960376"], ohm_by_oid["2960415"], ohm_by_oid["2960354"], ohm_by_oid["2960363"], ohm_by_oid["2960362"], mold_assr_7150].filter(Boolean));
          let od_fill32 = await uParts([ohm_by_oid["2960355"], ohm_by_oid["2960369"]].filter(Boolean));
          if (od_fill32 && od_ex) od_fill32 = await geomDiff(od_fill32, od_ex);
          let od_fill37 = od_ex ? await geomDiff(ohm_by_oid["2960369"], await uParts([od_ex, ohm_by_oid["2960355"]].filter(Boolean))) : ohm_by_oid["2960369"];
          let od_ex32 = await uParts([ohm_by_oid["2960363"], mold_assr_7150].filter(Boolean));
          let od_ex37 = await uParts([ohm_by_oid["2960362"], mold_assr_7150].filter(Boolean));
          if (s0 < t_myk) {
            let g32 = od_fill32 ? (await uParts([seg_g, od_fill32]) || seg_g) : seg_g;
            if (od_ex32) g32 = await geomDiff(g32, od_ex32) || g32;
            pushOhmGrp(era_tag, adm_l, grp_name, [s0, Math.min(s1, t_myk), g32, seg_en, seg_nl, is_remote, crk]);
          }
          if (s0 < t_kir && s1 > t_myk) {
            let g37 = od_fill37 ? (await uParts([seg_g, od_fill37]) || seg_g) : seg_g;
            if (od_ex37) g37 = await geomDiff(g37, od_ex37) || g37;
            pushOhmGrp(era_tag, adm_l, grp_name, [Math.max(s0, t_myk), Math.min(s1, t_kir), g37, seg_en, seg_nl, is_remote, crk]);
          }
          if (s0 < t_md40 && s1 > t_kir) {
            let g39 = mold_assr_7150 ? (await geomDiff(seg_g, mold_assr_7150) || seg_g) : seg_g;
            pushOhmGrp(era_tag, adm_l, grp_name, [Math.max(s0, t_kir), Math.min(s1, t_md40), g39, seg_en, seg_nl, is_remote, crk]);
          }
          if (s1 > t_md40) pushOhmGrp(era_tag, adm_l, grp_name, [Math.max(s0, t_md40), s1, seg_g, seg_en, seg_nl, is_remote, crk]);
        } else if (era_tag === "USSR" && adm_l === 1 && grp_name === "Leningrad Oblast" && ohm_by_oid["2958541"] && ["2959144", "2959145", "2959146"].includes(oid)) {
          let ps_rem = ohm_by_oid["2958542"] ? await geomDiff(ohm_by_oid["2958541"], ohm_by_oid["2958542"]) : ohm_by_oid["2958541"];
          let g_len_ps = ps_rem ? (await uParts([seg_g, ps_rem]) || seg_g) : seg_g;
          pushOhmGrp(era_tag, adm_l, grp_name, [s0, s1, g_len_ps, seg_en, seg_nl, is_remote, crk]);
        } else {
          pushOhmGrp(era_tag, adm_l, grp_name, [s0, s1, seg_g, seg_en, seg_nl, is_remote, crk]);
        }
      }
    }

    for (let [parent_nm, child_nms] of Object.entries(ao_parent_map)) {
      let pkey = `POST91|1|${parent_nm}`;
      if (!ohm_grouped[pkey]) continue;
      let child_parts = [];
      for (let i = 0; i < child_nms.length; i++) {
        let clist = ohm_grouped[`POST91|1|${child_nms[i]}`] || [];
        for (let x = 0; x < clist.length; x++) child_parts.push(clist[x][2]);
      }
      if (child_parts.length === 0) continue;
      let child_u = await uParts(child_parts);
      let new_items = [];
      for (let i = 0; i < ohm_grouped[pkey].length; i++) {
        let [s0, s1, g, nm, endo, rem, crk] = ohm_grouped[pkey][i];
        let gd = await geomDiff(g, child_u);
        if (gd) new_items.push([s0, s1, gd, nm, endo, rem, crk]);
      }
      ohm_grouped[pkey] = new_items;
    }

    let gkeys = Object.keys(ohm_grouped).sort();
    for (let i = 0; i < gkeys.length; i++) {
      let gk = gkeys[i];
      let [era_tag, adm_s, raw_en] = gk.split("|");
      let adm_l = parseInt(adm_s, 10);
      let items = ohm_grouped[gk].slice().sort(function (a, b) { return a[0] - b[0]; });
      let ivs = [];
      let is_rem = items.some(function (x) { return Boolean(x[5]); });
      let crk_item = items.find(function (x) { return Boolean(x[6]); });
      let crk = crk_item ? crk_item[6] : null;
      for (let x = 0; x < items.length; x++) {
        let [s0, s1, g, nm, endo] = items[x];
        if (ivs.length > 0 && s0 < ivs[ivs.length - 1].t_end) {
          if (s1 <= ivs[ivs.length - 1].t_end) continue;
          s0 = ivs[ivs.length - 1].t_end;
        }
        if (s1 <= s0) continue;
        let iv_ohm = { t_start: s0, t_end: s1, geom: g, name: nm, endonym: endo, adm_level: adm_l, source: src_ohm };
        let b_g = lib.GeosFramework.bounds(g);
        if (b_g && (b_g[2] - b_g[0]) > 180.0) {
          if (era_tag === "USSR") iv_ohm.state_id_override = 7150;
          else if (era_tag === "POST91") iv_ohm.state_id_override = 7669;
        }
        ivs.push(iv_ohm);
      }
      if (ivs.length > 0) {
        let slug_src = CYR_RE.test(raw_en) ? translitCyrToLat(raw_en, tables) : raw_en;
        let slug = slug_src.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
        if (!slug) continue;
        let extra_opts = {
          allow_remote_polity: is_rem,
          is_island: raw_en.toLowerCase().includes("sakhalin"),
          cross_region_key: crk
        };
        if (era_tag === "USSR") extra_opts.exclude_state_ids = [7002, 7654, 7656, 7657, 7668, 7669, 7651, 7652, 7653];
        else if (era_tag === "POST91" && raw_en.toLowerCase().includes("ingushetia")) extra_opts.exclude_state_ids = [7668];
        else if (era_tag === "PRE22" && raw_en.toLowerCase().includes("vodskaya")) extra_opts.exclude_state_ids = [4153];
        else if (era_tag === "PRE22" && raw_en.toLowerCase().includes("volhynia")) extra_opts.exclude_state_ids = [7051, 7045, 7120, 6650];
        await resolveAndEmit(records, excl, `POL_OHM_${era_tag}_L${adm_l}_${slug}`, ivs, df, meta, tables, extra_opts);
      }
    }

    //Return statement
    return [ohm_soviet_names, ohm_post91_names];
  };

  module.exports = {
    extractImperialEras: extractImperialEras,
    extractSovietAndTracedPlates: extractSovietAndTracedPlates
  };
}
