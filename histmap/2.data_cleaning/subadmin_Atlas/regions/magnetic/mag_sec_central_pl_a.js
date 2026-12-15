//Import libraries
let fs = require("fs");
let readline = require("readline");

let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

/**
 * Runs Part A of `extractCentralEuropeAndPoland`: HRE, Austria-Hungary, Confed, Carpathian Basin, Napoleon, Ottoman Hungary.
 * @alias magnetic.mag_sec_central_pl_a.extractCentralPartA
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<Object>}
 */
async function extractCentralPartA (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let ts = lib.ts;

  // Load HistoGIS dump filtered by target_srcs
  let hg_path = mc.findGeojson("histogis-dump.jsonl");
  let hg_by_src = {};
  let target_srcs = new Set(tables.target_srcs || []);
  let milgr_extra_gs = [];
  if (hg_path && fs.existsSync(hg_path)) {
    let rl = readline.createInterface({ input: fs.createReadStream(hg_path, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (let line of rl) {
      if (!line.trim()) continue;
      let obj = JSON.parse(line);
      let pr = obj.properties || obj;
      let s = String(pr.source || "");
      let sid = s.split("/api/source/").pop().replace(/\/\?format=json$/, "").replace(/\/+$/, "");
      if (target_srcs.has(sid)) {
        let nm_hg = String(pr.name || "");
        if (sid === "224" && nm_hg === "Békés" && obj.geometry) {
          let g_hg = await lib.repairGeom(obj.geometry);
          let parts_hg = [];
          for (let p of mc.splitPolygons(g_hg)) {
            let ctr = await GeosFramework.centroid(p);
            let cx = Array.isArray(ctr) ? ctr[0] : (ctr && ctr.coordinates ? ctr.coordinates[0] : -99.0);
            if (ctr && cx > 19.5) parts_hg.push(p);
          }
          if (parts_hg.length > 0) obj.geometry = await mc.unionGeoms(parts_hg);
        } else if (sid === "141" && nm_hg === "Freie Stadt Fiume mit Gebiet" && obj.geometry) {
          let g_hg = await lib.repairGeom(obj.geometry);
          let parts_hg = [];
          for (let p of mc.splitPolygons(g_hg)) {
            let ctr = await GeosFramework.centroid(p);
            let cx = Array.isArray(ctr) ? ctr[0] : (ctr && ctr.coordinates ? ctr.coordinates[0] : 99.0);
            if (ctr && cx < 15.0) {
              parts_hg.push(p);
            } else if (ctr) {
              milgr_extra_gs.push(p);
            }
          }
          if (parts_hg.length > 0) obj.geometry = await mc.unionGeoms(parts_hg);
        }
        if (!hg_by_src[sid]) hg_by_src[sid] = [];
        hg_by_src[sid].push(obj);
      }
    }
  }

  let hgDates = (arg0_ft, arg1_d0, arg2_d1) => {
    let pr = arg0_ft.properties || arg0_ft;
    return [mc.parseTsSafe(pr.start_date, arg1_d0), mc.parseTsSafe(pr.end_date, arg2_d1)];
  };
  let hre_c_map = meta.hre_circles_en;
  let ah_cr_map = meta.ah_crownlands_en;
  let de_rb_map = meta.de_regbez_en;
  let de_st_map = meta.de_states_en;

  let hgNmFn = (arg0_ft, arg1_tag) => {
    let raw = mc.cleanName((arg0_ft.properties || arg0_ft).name || "");
    if (!raw || raw === "Kreisfreies Gebiet") return null;
    if (arg1_tag.startsWith("HRE_C")) return [hre_c_map[raw] || raw, raw];
    if (arg1_tag.startsWith("AH_CR")) return ah_cr_map[raw] ? [ah_cr_map[raw].name, ah_cr_map[raw].endonym] : [raw, raw];
    if (arg1_tag.startsWith("AH_BZ")) return mc.ahBezirkResolve(raw, meta);
    if (arg1_tag.startsWith("DE_CONF")) return de_st_map[raw] ? [de_st_map[raw].name, de_st_map[raw].endonym] : [raw, raw];
    if (arg1_tag.startsWith("DE_PRU_P")) return de_rb_map[raw] ? [de_rb_map[raw].name, de_rb_map[raw].endonym] : [`Province of ${raw}`, `Provinz ${raw}`];
    if (arg1_tag.startsWith("DE_PRU")) return de_rb_map[raw] ? [de_rb_map[raw].name, de_rb_map[raw].endonym] : [`${raw} Region`, `Regierungsbezirk ${raw}`];
    return [raw, raw];
  };

  let unionFile = async (arg0_fn, arg1_flt) => {
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(arg0_fn));
    let gs = [];
    for (let i = 0; i < feats.length; i++) {
      let ft = feats[i];
      if (!arg1_flt || arg1_flt(ft)) {
        let g = await mc.cleanSimpleGeom(ft.geometry);
        if (g) gs.push(g);
      }
    }
    return await mc.unionGeoms(gs);
  };

  let ch_u = await unionFile("switzerland_cantons.geojson");
  let cz_u = await unionFile("cz_1921_zeme.geojson");
  let it15_u = await unionFile("italy_states_giustizierati_1500_euratlas.geojson");
  let sav_u = await unionFile("savoy_1780_historical_gis_chambru_savoy_provinces_b1780.geojson");
  let fr_gen_u = await unionFile("fr_1789_generalites_brette_dissolved.geojson");
  let nl_pre_u = await unionFile("nl_1830_provinces_nlgis.geojson", (arg0_ft) => {
    let pnm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.province_name) || "");
    return pnm !== "Limburg" && pnm !== "Noord-Brabant";
  });
  let nl_all_u = await unionFile("nl_1830_provinces_nlgis.geojson");
  let be_u = await unionFile("eurostat_nuts2_2021_10m.geojson", (arg0_ft) => String((arg0_ft.properties && arg0_ft.properties.id) || "").startsWith("BE"));
  let plc_u = await unionFile("ihpan_plc_1772_voivodeships.geojson");

  // Master Carpathian Basin 71-County Topology
  let sett_hu = mc.loadGeojsonFeatures(mc.findGeojson("gista_hungary_1910_settlement_centroids_wgs84.geojson"));
  let megye_votes = new Map();
  for (let i = 0; i < sett_hu.length; i++) {
    let pr = sett_hu[i].properties || {};
    let tid = String(pr.IDTel1910 || "").slice(0, 3);
    let mnm = mc.cleanName(pr.Megye_1910 || "");
    if (tid.startsWith("M") && mnm && mnm !== tid) {
      if (!megye_votes.has(tid)) megye_votes.set(tid, new Map());
      let m = megye_votes.get(tid);
      m.set(mnm, (m.get(mnm) || 0) + 1);
    }
  }
  let id_to_megye = {};
  for (let [tid, cnts] of megye_votes.entries()) {
    let best_nm = tid;
    let best_v = -1;
    for (let [nm, v] of cnts.entries()) {
      if (v > best_v) {
        best_v = v;
        best_nm = nm;
      }
    }
    id_to_megye[tid] = best_nm;
  }

  let hu_jaras = mc.loadGeojsonFeatures(mc.findGeojson("gista_hungary_1910_varmegyek_counties_wgs84.geojson"));
  let hu_by_code = new Map();
  for (let i = 0; i < hu_jaras.length; i++) {
    let mid = mc.cleanName((hu_jaras[i].properties && hu_jaras[i].properties.IDMegye) || "");
    let gm = await mc.cleanSimpleGeom(hu_jaras[i].geometry);
    if (mid && gm) {
      if (!hu_by_code.has(mid)) hu_by_code.set(mid, []);
      hu_by_code.get(mid).push(gm);
    }
  }
  let hu_63 = {};
  for (let mid of Array.from(hu_by_code.keys()).sort()) {
    hu_63[mid] = [id_to_megye[mid] || mid, await mc.unionGeoms(hu_by_code.get(mid))];
  }

  let hr_feats = mc.loadGeojsonFeatures(mc.findGeojson("gista_croatia_slavonia_1910_counties_wgs84.geojson"));
  let hr_8 = [];
  for (let i = 0; i < hr_feats.length; i++) {
    let pr = hr_feats[i].properties || {};
    let hr_nm = mc.cleanName(pr.Megyenev_1 || pr.Megyenev_H || "");
    let hu_nm = mc.cleanName(pr.Megyenev_H || hr_nm);
    let ghr = await mc.cleanSimpleGeom(hr_feats[i].geometry);
    if (hr_nm && ghr) hr_8.push([hr_nm, hu_nm, ghr]);
  }
  let croatia_u = await mc.unionGeoms(hr_8.map((arg0_r) => arg0_r[2]));
  let carp_u = await mc.unionGeoms(Object.values(hu_63).map((arg0_v) => arg0_v[1]).concat(hr_8.map((arg0_r) => arg0_r[2])));

  let hre_excl_base = await mc.unionGeoms([ch_u, cz_u, it15_u, carp_u]);
  let hre_excl_1581 = await mc.unionGeoms([hre_excl_base, nl_pre_u]);
  let hre_excl_1600 = await mc.unionGeoms([hre_excl_1581, fr_gen_u]);
  let hre_excl_1648 = await mc.unionGeoms([hre_excl_base, nl_all_u, fr_gen_u, plc_u]);
  let hre_excl_1700 = await mc.unionGeoms([hre_excl_1648, sav_u]);
  let hre_excl_1795 = await mc.unionGeoms([hre_excl_1700, be_u]);

  let eu14_gs = [];
  for (let i = 0; i < out.length; i++) {
    let rec14 = out[i];
    if (rec14.adm_level === 1 && String(rec14.entity_uid || "").startsWith("MAG_EU_1400")) {
      let tl14 = rec14.timeline || [];
      for (let x = 0; x < tl14.length; x++) {
        let gg14 = tl14[x].geom;
        if (gg14 && gg14 !== "SAME") {
          let g14 = await lib.repairGeom(gg14);
          if (g14) eu14_gs.push(g14);
        }
      }
    }
  }
  let hre_excl_1500 = eu14_gs.length > 0 ? await mc.unionGeoms([hre_excl_base].concat(eu14_gs)) : hre_excl_base;

  for (let sid141 of ["140", "141"]) {
    let list141 = hg_by_src[sid141] || [];
    for (let i = 0; i < list141.length; i++) {
      let ft141 = list141[i];
      let pr141 = ft141.properties || ft141;
      let nm141 = String(pr141.name || "").toLowerCase();
      if (nm141.indexOf("kroatien") !== -1 || nm141.indexOf("croatien") !== -1) {
        let g141 = ft141.geometry ? await mc.cleanSimpleGeom(ft141.geometry) : null;
        let ug141 = await mc.unionGeoms([g141, croatia_u].concat(milgr_extra_gs));
        if (ug141) ft141.geometry = ug141;
      }
    }
  }

  let silesia_gs = [];
  for (let ft of (hg_by_src["248"] || [])) {
    if (mc.cleanName((ft.properties || ft).name || "") === "Schlesien" && ft.geometry) {
      let g = await mc.cleanSimpleGeom(ft.geometry);
      if (g) silesia_gs.push(g);
    }
  }
  let silesia_248 = await mc.unionGeoms(silesia_gs);
  let ts_1871_emp = ts(1871, 1, 18);
  let ts_1918_end = ts(1918, 10, 31);
  let conf_keep = new Set(tables.conf_keep || []);

  let pruPDates = (arg0_ft, arg1_d0, arg2_d1) => {
    let pr = arg0_ft.properties || arg0_ft;
    let nm_p = mc.cleanName(pr.name || "");
    let t0_v = mc.parseTsSafe(pr.start_date, arg1_d0);
    let t1_v = mc.parseTsSafe(pr.end_date, arg2_d1);
    if (nm_p === "Hessen-Nassau") t0_v = ts(1866, 10, 1);
    if (t1_v === null || t1_v === undefined || t1_v > ts_1871_emp) t1_v = ts_1871_emp;
    return [t0_v, t1_v];
  };
  let pruRbDates = (arg0_ft, arg1_d0, arg2_d1) => {
    let pr = arg0_ft.properties || arg0_ft;
    let t0_v = mc.parseTsSafe(pr.start_date, arg1_d0);
    let t1_v = mc.parseTsSafe(pr.end_date, arg2_d1);
    if (t1_v === null || t1_v === undefined || t1_v > ts_1871_emp) t1_v = ts_1871_emp;
    return [t0_v, t1_v];
  };
  let ahBzDates = (arg0_ft, arg1_d0, arg2_d1) => {
    let pr = arg0_ft.properties || arg0_ft;
    let t0_v = mc.parseTsSafe(pr.start_date, arg1_d0);
    let t1_v = mc.parseTsSafe(pr.end_date, arg2_d1);
    if (t1_v === null || t1_v === undefined || t1_v > ts_1918_end) t1_v = ts_1918_end;
    return [t0_v, t1_v];
  };

  let hd_80_u_cache = null;
  let getHd80U = async () => {
    if (hd_80_u_cache !== null) return hd_80_u_cache;
    let f80s = mc.loadGeojsonFeatures(mc.findGeojson("eu_hist_germany_1880.geojson"));
    let gs = [];
    for (let i = 0; i < f80s.length; i++) {
      if (String((f80s[i].properties && f80s[i].properties.STAAT_NAME) || "") === "Hessen-Darmstadt" && f80s[i].geometry) {
        let g = await mc.cleanSimpleGeom(f80s[i].geometry);
        if (g) gs.push(g);
      }
    }
    hd_80_u_cache = await mc.unionGeoms(gs);
    return hd_80_u_cache;
  };

  let hg_layer_specs = [
    ["216", "HRE_C1512", 1, "hre_circles", 1500, 1555],
    ["215", "HRE_C1555", 1, "hre_circles", 1555, 1648],
    ["220", "HRE_C1648", 1, "hre_circles", 1648, 1792],
    ["217", "HRE_C1792", 1, "hre_circles", 1792, 1806],
    ["248", "DE_PRU_P1", 1, "histogis_central", 1815, 1829],
    ["249", "DE_PRU_P1B", 1, "histogis_central", 1822, 1834],
    ["251", "DE_PRU_P1C", 1, "histogis_central", 1834, 1866],
    ["252", "DE_PRU_P2", 1, "histogis_central", 1815, 1871],
    ["225", "DE_PRU_RB1", 2, "histogis_central", 1818, 1830],
    ["226", "DE_PRU_RB2", 2, "histogis_central", 1822, 1837],
    ["227", "DE_PRU_RB3", 2, "histogis_central", 1818, 1867],
    ["228", "DE_PRU_RB4", 2, "histogis_central", 1830, 1871],
    ["229", "DE_PRU_RB5", 2, "histogis_central", 1837, 1871],
    ["230", "DE_PRU_RB6", 2, "histogis_central", 1878, 1906],
    ["231", "DE_PRU_RB7", 2, "histogis_central", 1818, 1871],
    ["127", "AH_CR0A", 1, "ah_crownlands", 1815, 1846],
    ["128", "AH_CR0B", 1, "ah_crownlands", 1815, 1849],
    ["129", "AH_CR1", 1, "ah_crownlands", 1815, 1849],
    ["130", "AH_CR1B", 1, "ah_crownlands", 1815, 1851],
    ["131", "AH_CR1C", 1, "ah_crownlands", 1851, 1860],
    ["132", "AH_CR1D", 1, "ah_crownlands", 1815, 1861],
    ["133", "AH_CR1E", 1, "ah_crownlands", 1849, 1861],
    ["134", "AH_CR1F", 1, "ah_crownlands", 1851, 1867],
    ["135", "AH_CR2", 1, "ah_crownlands", 1815, 1868],
    ["140", "AH_CR3A", 1, "ah_crownlands", 1867, 1882],
    ["141", "AH_CR3", 1, "ah_crownlands", 1867, 1918],
    ["224", "AH_BZ1", 2, "histogis_central", 1815, 1850],
    ["255", "AH_BZ2", 2, "histogis_central", 1849, 1861],
    ["209", "AH_BZ2B", 2, "histogis_central", 1850, 1918],
    ["210", "AH_BZ2C", 2, "histogis_central", 1866, 1918],
    ["211", "AH_BZ2D", 2, "histogis_central", 1850, 1918],
    ["212", "AH_BZ2E", 2, "histogis_central", 1867, 1918],
    ["213", "AH_BZ3", 2, "histogis_central", 1815, 1918],
    ["162", "DE_CONF_162", 1, "histogis_central", 1815, 1827],
    ["166", "DE_CONF_166", 1, "histogis_central", 1815, 1850],
    ["167", "DE_CONF_167", 1, "histogis_central", 1815, 1853],
    ["168", "DE_CONF_168", 1, "histogis_central", 1815, 1863],
    ["171", "DE_CONF_171", 1, "histogis_central", 1815, 1867],
    ["172", "DE_CONF_172", 1, "histogis_central", 1815, 1867],
    ["173", "DE_CONF_173", 1, "histogis_central", 1815, 1871],
    ["242", "DE_CONF_242", 1, "histogis_central", 1816, 1867]
  ];

  for (let i = 0; i < hg_layer_specs.length; i++) {
    let [sid, tag, adm_l, src_k, y0, y1] = hg_layer_specs[i];
    let feats = hg_by_src[sid] || [];
    if (tag.startsWith("HRE_C")) {
      let hre_src = sc.cleanSourceString(meta.sources.hre_circles);
      let wins = null;
      if (tag === "HRE_C1512") {
        wins = [[ts(1500), ts(1512), hre_excl_1500], [ts(1512), ts(1555), hre_excl_base]];
      } else if (tag === "HRE_C1555") {
        wins = [[ts(1555), ts(1581), hre_excl_base], [ts(1581), ts(1600), hre_excl_1581], [ts(1600), ts(1648), hre_excl_1600]];
      } else if (tag === "HRE_C1648") {
        wins = [[ts(1648), ts(1700), hre_excl_1648], [ts(1700), ts(1792), hre_excl_1700]];
      } else {
        wins = [[ts(1792), ts(1795), hre_excl_1700], [ts(1795), ts(1806), hre_excl_1795]];
      }
      let kf_groups = new Map();
      for (let idx_c = 0; idx_c < feats.length; idx_c++) {
        let ft = feats[idx_c];
        let raw_c = mc.cleanName((ft.properties || ft).name || "");
        let gc_raw = await mc.cleanSimpleGeom(ft.geometry);
        if (!gc_raw) continue;
        if (raw_c === "Kreisfreies Gebiet") {
          for (let x = 0; x < wins.length; x++) {
            let [a0, a1, ex_m] = wins[x];
            let ex_kf = await mc.unionGeoms([ex_m, silesia_248]);
            let gk = ex_kf ? ((await mc.diffGeom(gc_raw, ex_kf)) || gc_raw) : gc_raw;
            if (!gk) continue;
            let lus_g = await mc.clipGeom(gk, GeosFramework.makeBox(13.2, 50.7, 15.35, 52.35));
            let mont_g = await mc.clipGeom(gk, GeosFramework.makeBox(6.4, 47.2, 7.2, 47.8));
            let jev_g = await mc.clipGeom(gk, GeosFramework.makeBox(7.6, 53.3, 8.35, 53.9));
            let claimed_kf = await mc.unionGeoms([lus_g, mont_g, jev_g]);
            let rem_box_g = await mc.clipGeom(gk, GeosFramework.makeBox(6.8, 47.6, 13.0, 51.6));
            let rem_kf = claimed_kf ? await mc.diffGeom(rem_box_g, claimed_kf) : rem_box_g;
            let kf_defs = [
              ["LUSATIA", "Margraviate of Lusatia", "Markgrafschaft Lausitz", lus_g],
              ["MONTBELIARD", "County of Montbéliard", "Grafschaft Mömpelgard / Comté de Montbéliard", mont_g],
              ["JEVER", "Lordship of Jever", "Herrschaft Jever", jev_g],
              ["IMMEDIATE", "Imperial Immediate Territories", "Reichsritterschaft / Kreisfreie Gebiete", rem_kf]
            ];
            for (let z = 0; z < kf_defs.length; z++) {
              let [k_tag, k_en, k_end, k_g] = kf_defs[z];
              if (k_g && (await approxKm2(k_g)) >= 80.0) {
                if (!kf_groups.has(k_tag)) kf_groups.set(k_tag, []);
                kf_groups.get(k_tag).push({ t_start: a0, t_end: a1, geom: k_g, name: k_en, endonym: k_end, adm_level: 1, source: hre_src, allow_large_constituent: true });
              }
            }
          }
          continue;
        }
        let c_nm_res = hgNmFn(ft, tag);
        if (!c_nm_res) continue;
        let [c_en, c_end] = c_nm_res;
        let ivs_c = [];
        for (let x = 0; x < wins.length; x++) {
          let [a0, a1, ex_m] = wins[x];
          let gc_cl = ex_m ? ((await mc.diffGeom(gc_raw, ex_m)) || gc_raw) : gc_raw;
          if (gc_cl && (await approxKm2(gc_cl)) >= 80.0) {
            let allow_lg_c = c_en.toLowerCase().indexOf("austrian") !== -1 || c_end.toLowerCase().indexOf("österreich") !== -1;
            ivs_c.push({ t_start: a0, t_end: a1, geom: gc_cl, name: c_en, endonym: c_end, adm_level: 1, source: hre_src, allow_large_constituent: allow_lg_c });
          }
        }
        if (ivs_c.length > 0) await mc.resolveAndAppend(out, excluded, mc.slugUid(`MAG_${tag}`, `${c_en}_${idx_c}`), ivs_c, proxy, meta);
      }
      for (let k_tag of Array.from(kf_groups.keys()).sort()) {
        await mc.resolveAndAppend(out, excluded, `MAG_${tag}_${k_tag}`, kf_groups.get(k_tag), proxy, meta);
      }
      continue;
    }

    let flt_fn = null;
    let dates_fn = hgDates;
    let large_fn = (arg0_ft, arg1_nm) => {
      let nl = arg1_nm.toLowerCase();
      return nl.indexOf("böhmen") !== -1 || nl.indexOf("bohemia") !== -1 || nl.indexOf("österreich") !== -1 || nl.indexOf("austria") !== -1;
    };
    if (tag === "AH_BZ1" || tag === "AH_BZ2") {
      flt_fn = async (arg0_ft) => {
        if (!carp_u) return true;
        let g = await mc.cleanSimpleGeom(arg0_ft.geometry);
        let rp = g ? await GeosFramework.representativePoint(g) : null;
        let rp_g = rp ? (Array.isArray(rp) ? { type: "Point", coordinates: rp } : rp) : null;
        return rp_g ? !(await GeosFramework.contains(carp_u, rp_g)) : true;
      };
    } else if (tag === "DE_PRU_P1C") {
      flt_fn = (arg0_ft) => mc.cleanName((arg0_ft.properties || arg0_ft).name || "") === "Rheinprovinz";
    } else if (tag.startsWith("DE_CONF_")) {
      flt_fn = (arg0_ft) => {
        let nm = mc.cleanName((arg0_ft.properties || arg0_ft).name || "");
        return (tag === "DE_CONF_173") ? (nm === "Waldeck") : conf_keep.has(nm);
      };
      large_fn = () => true;
    } else if (tag.startsWith("AH_CR")) {
      large_fn = () => true;
    }
    if (tag.startsWith("DE_PRU_P")) {
      dates_fn = pruPDates;
      large_fn = () => true;
    } else if (tag.startsWith("DE_PRU_RB")) {
      dates_fn = pruRbDates;
    } else if (tag === "AH_BZ2E") {
      dates_fn = ahBzDates;
    }
    if (tag === "DE_CONF_171" || tag === "DE_CONF_172") {
      let hd_80_u = await getHd80U();
      let clipped_feats = [];
      for (let x = 0; x < feats.length; x++) {
        let ft_c = feats[x];
        let rn_c = mc.cleanName((ft_c.properties || ft_c).name || "");
        if (!conf_keep.has(rn_c)) continue;
        if (rn_c === "Hessen-Darmstadt" && hd_80_u) {
          let gc_hd = await mc.diffGeom(await mc.cleanSimpleGeom(ft_c.geometry), hd_80_u);
          if (gc_hd && (await approxKm2(gc_hd)) >= 40.0) {
            clipped_feats.push({
              type: "Feature",
              geometry: gc_hd,
              properties: Object.assign({}, ft_c.properties || {}, { end_date: "1866-09-03" })
            });
          }
        } else {
          clipped_feats.push(ft_c);
        }
      }
      feats = clipped_feats;
    }
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_${tag}`, ts(y0), ts(y1), adm_l, src_k,
      (arg0_ft) => hgNmFn(arg0_ft, tag),
      null, flt_fn, null, null, large_fn, false, dates_fn
    );
  }

  // Land of Lauenburg and Butow
  let hre_220_gs = [];
  for (let ft of (hg_by_src["220"] || [])) {
    if (mc.cleanName((ft.properties || ft).name || "") !== "Kreisfreies Gebiet" && ft.geometry) {
      let g = await mc.cleanSimpleGeom(ft.geometry);
      if (g) hre_220_gs.push(g);
    }
  }
  let hre_c220_u = await mc.unionGeoms(hre_220_gs);
  let pom_251_gs = [];
  for (let ft of (hg_by_src["251"] || [])) {
    if (mc.cleanName((ft.properties || ft).name || "") === "Pommern" && ft.geometry) {
      let g = await mc.cleanSimpleGeom(ft.geometry);
      if (g) pom_251_gs.push(g);
    }
  }
  let pom_251_u = await mc.unionGeoms(pom_251_gs);
  if (pom_251_u) {
    let lb_excl = await mc.unionGeoms([hre_c220_u, plc_u]);
    let lauenburg_g = await mc.diffGeom(await mc.clipGeom(pom_251_u, GeosFramework.makeBox(16.8, 53.9, 18.2, 54.9)), lb_excl);
    if (lauenburg_g && (await approxKm2(lauenburg_g)) >= 80.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_DE_LAUENBURG_BUTOW", [
        { t_start: ts(1657, 11, 6), t_end: ts(1806, 8, 6), geom: lauenburg_g, name: "Land of Lauenburg and Bütow", endonym: "Land Lauenburg und Bütow", adm_level: 1, source: sc.cleanSourceString(meta.sources.hre_circles), allow_large_constituent: true }
      ], proxy, meta);
    }
  }

  // Carpathian Basin ADM2 & L1 Crowns
  let pol_2404_1100 = await mc.getPolityGeom(proxy, 2404, ts(1100, 6, 1));
  let pol_2404_1300 = await mc.getPolityGeom(proxy, 2404, ts(1300, 6, 1));
  let pol_4185_1500 = await mc.getPolityGeom(proxy, 4185, ts(1500, 6, 1));
  let pol_3867_1600 = await mc.getPolityGeom(proxy, 3867, ts(1600, 6, 1));
  let pol_4645_1600 = await mc.getPolityGeom(proxy, 4645, ts(1600, 6, 1));
  let pol_3867_1700 = await mc.getPolityGeom(proxy, 3867, ts(1700, 6, 1));
  let pol_4581_1700 = await mc.getPolityGeom(proxy, 4581, ts(1700, 6, 1));
  let pol_3867_1777 = await mc.getPolityGeom(proxy, 3867, ts(1777, 6, 1));
  let pol_4090_1600 = await mc.getPolityGeom(proxy, 4090, ts(1600, 6, 1));
  let pol_4090_1700 = await mc.getPolityGeom(proxy, 4090, ts(1700, 6, 1));
  let carp_1600_mask = await mc.unionGeoms([pol_3867_1600, pol_4645_1600]);
  let carp_1700_mask = await mc.unionGeoms([pol_3867_1700, pol_4581_1700]);
  let carp_1777_mask = pol_3867_1777;
  let hu_cty_src = sc.cleanSourceString(meta.sources.ah_hungary_1910);

  let transylv_codes = new Set(["M49", "M50", "M51", "M52", "M53", "M54", "M55", "M56", "M57", "M58", "M59", "M60", "M61", "M62", "M63"]);
  let banat_codes = new Set(["M46", "M47", "M48"]);
  let hu_proper_u = await mc.unionGeoms(Object.keys(hu_63).filter((arg0_m) => !transylv_codes.has(arg0_m) && !banat_codes.has(arg0_m)).map((arg0_m) => hu_63[arg0_m][1]));
  let banat_u = await mc.unionGeoms(Array.from(banat_codes).filter((arg0_m) => Boolean(hu_63[arg0_m])).map((arg0_m) => hu_63[arg0_m][1]));
  let hu_with_banat_u = await mc.unionGeoms([hu_proper_u, banat_u]);
  let transylv_u = await mc.unionGeoms(Array.from(transylv_codes).filter((arg0_m) => Boolean(hu_63[arg0_m])).map((arg0_m) => hu_63[arg0_m][1]));

  let carp_eras = [
    [ts(1038), ts(1150), pol_2404_1100],
    [ts(1150), ts(1490), pol_2404_1300],
    [ts(1490), ts(1526, 8, 29), pol_4185_1500],
    [ts(1526, 8, 29), ts(1699, 1, 26), carp_1600_mask],
    [ts(1699, 1, 26), ts(1718, 7, 21), carp_1700_mask],
    [ts(1718, 7, 21), ts(1867, 5, 29), carp_1777_mask]
  ];
  for (let mid of Object.keys(hu_63).sort()) {
    let [mnm, gm] = hu_63[mid];
    let en_c = `${mnm.replace(" és ", " and ")} County`;
    let end_c = `${mnm} vármegye`;
    let is_tr_cty = transylv_codes.has(mid);
    let ivs_c = [];
    for (let i = 0; i < carp_eras.length; i++) {
      let [t0_c, t1_c, cmask] = carp_eras[i];
      if (is_tr_cty && t0_c >= ts(1526, 8, 29)) continue;
      if (cmask) {
        let gc = await mc.clipGeom(gm, cmask);
        if (gc && (await approxKm2(gc)) >= 80.0) {
          ivs_c.push({ t_start: t0_c, t_end: t1_c, geom: gc, name: en_c, endonym: end_c, adm_level: 2, source: hu_cty_src });
        }
      }
    }
    ivs_c.push({ t_start: ts(1867, 5, 29), t_end: ts(1920, 6, 4), geom: gm, name: en_c, endonym: end_c, adm_level: 2, source: hu_cty_src });
    await mc.resolveAndAppend(out, excluded, `MAG_HU_CTY_${mid}`, ivs_c, proxy, meta);
  }

  //Transylvania Habsburg-era ADM2 (1683-1867): 27 authentic Unio Trium Nationum seats & counties
  let tr_1810_a2_path = mc.findGeojson("transylvania_1810.geojson");
  if (tr_1810_a2_path) {
    let tr_1810_a2_feats = await mc.loadGeojsonFeatures(tr_1810_a2_path);
    let tr_1810_a2_src = sc.cleanSourceString(meta.sources.transylvania_1810 || hu_cty_src);
    for (let i = 0; i < tr_1810_a2_feats.length; i++) {
      let ft = tr_1810_a2_feats[i];
      let pr = ft.properties || {};
      let tr_nm = mc.cleanName(pr.name || "");
      let tr_endo = mc.cleanName(pr.endonym || tr_nm);
      let tr_g = await mc.cleanSimpleGeom(ft.geometry);
      if (!tr_nm || !tr_g) continue;
      let tr_clipped = hu_with_banat_u ? await mc.diffGeom(tr_g, hu_with_banat_u) : tr_g;
      if (!tr_clipped || (await approxKm2(tr_clipped)) < 5.0) continue;
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_TR1810_A2", tr_nm), [{
        t_start: ts(1683, 9, 12),
        t_end: ts(1867, 5, 29),
        geom: tr_clipped,
        name: tr_nm,
        endonym: tr_endo,
        adm_level: 2,
        source: tr_1810_a2_src
      }], proxy, meta);
    }
  }
  for (let i = 0; i < hr_8.length; i++) {
    let [hr_nm, hu_nm, ghr] = hr_8[i];
    let en_hr = `${hr_nm} County`;
    let end_hr = `${hr_nm} županija / ${hu_nm} vármegye`;
    let ivs_hr = [];
    for (let x = 0; x < carp_eras.length; x++) {
      let [t0_c, t1_c, cmask] = carp_eras[x];
      let t1_use = (x === carp_eras.length - 1) ? ts(1868, 11, 17) : t1_c;
      if (cmask) {
        let gc = await mc.clipGeom(ghr, cmask);
        if (gc && (await approxKm2(gc)) >= 80.0) {
          ivs_hr.push({ t_start: t0_c, t_end: t1_use, geom: gc, name: en_hr, endonym: end_hr, adm_level: 2, source: hu_cty_src });
        }
      }
    }
    ivs_hr.push({ t_start: ts(1868, 11, 17), t_end: ts(1918, 10, 29), geom: ghr, name: en_hr, endonym: end_hr, adm_level: 2, source: hu_cty_src });
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_HR_CTY", hr_nm), ivs_hr, proxy, meta);
  }
  let clipU = async (arg0_geom, arg1_pol) => {
    let out_g = await mc.clipGeom(arg0_geom, arg1_pol);
    return (out_g && (await approxKm2(out_g)) >= 150.0) ? out_g : null;
  };

  let ivs_kh = [];
  for (let [t0_k, t1_k, base_k, pol_k] of [
    [ts(1526, 8, 29), ts(1699, 1, 26), hu_with_banat_u, pol_3867_1600],
    [ts(1699, 1, 26), ts(1718, 7, 21), hu_with_banat_u, pol_3867_1700],
    [ts(1718, 7, 21), ts(1778, 6, 6), hu_proper_u, pol_3867_1777],
    [ts(1778, 6, 6), ts(1815), hu_with_banat_u, pol_3867_1777]
  ]) {
    let gk = await clipU(base_k, pol_k);
    if (gk) ivs_kh.push({ t_start: t0_k, t_end: t1_k, geom: gk, name: "Kingdom of Hungary", endonym: "Magyar Királyság / Regnum Hungariae", adm_level: 1, source: hu_cty_src, allow_large_constituent: true });
  }
  if (ivs_kh.length > 0) await mc.resolveAndAppend(out, excluded, "MAG_HU_CR_KINGDOM_OF_HUNGARY", ivs_kh, proxy, meta);

  let ivs_tr = [];
  for (let [t0_t, t1_t, pol_t] of [[ts(1683), ts(1718, 7, 21), carp_1700_mask], [ts(1718, 7, 21), ts(1815), carp_1777_mask]]) {
    let gt = await clipU(transylv_u, pol_t);
    if (gt) ivs_tr.push({ t_start: t0_t, t_end: t1_t, geom: gt, name: "Principality of Transylvania", endonym: "Erdélyi Fejedelemség", adm_level: 1, source: hu_cty_src });
  }
  if (ivs_tr.length > 0) await mc.resolveAndAppend(out, excluded, "MAG_HU_CR_TRANSYLVANIA", ivs_tr, proxy, meta);

  let ivs_cro = [];
  for (let [t0_r, t1_r, pol_r] of [[ts(1526, 8, 29), ts(1699, 1, 26), pol_3867_1600], [ts(1699, 1, 26), ts(1718, 7, 21), pol_3867_1700], [ts(1718, 7, 21), ts(1815), pol_3867_1777]]) {
    let gcr = await clipU(croatia_u, pol_r);
    if (gcr) ivs_cro.push({ t_start: t0_r, t_end: t1_r, geom: gcr, name: "Kingdom of Croatia and Slavonia", endonym: "Kraljevina Hrvatska i Slavonija / Horvát-Szlavónország", adm_level: 1, source: hu_cty_src });
  }
  if (ivs_cro.length > 0) await mc.resolveAndAppend(out, excluded, "MAG_HU_CR_CROATIA_SLAVONIA", ivs_cro, proxy, meta);

  let g_banat = await clipU(banat_u, pol_3867_1777);
  if (g_banat) {
    await mc.resolveAndAppend(out, excluded, "MAG_HU_CR_BANAT_TEMESWAR", [
      { t_start: ts(1718, 7, 21), t_end: ts(1778, 6, 6), geom: g_banat, name: "Banat of Temeswar", endonym: "Temesi Bánság / Temeswarer Banat", adm_level: 1, source: hu_cty_src }
    ], proxy, meta);
  }

  // German Confederation & Empire Sub-State ADM1/2
  let de80_src = sc.cleanSourceString(meta.sources.de_confed_1848);
  let de80_feats = mc.loadGeojsonFeatures(mc.findGeojson("eu_hist_germany_1880.geojson"));
  let de80_en = tables.de80_en || {};
  let de71_feats = mc.loadGeojsonFeatures(mc.findGeojson("mpidr_german_empire_1871_districts.geojson"));
  let nonpru_states = new Set(["Bayern", "Sachsen", "Baden", "Württemberg", "Hessen-Darmstadt", "Oldenburg", "Sachsen-Coburg und Gotha"]);
  let han_names = new Set(["Hannover", "Hildesheim", "Lüneburg", "Stade", "Osnabrück", "Aurich"]);

  for (let i = 0; i < de80_feats.length; i++) {
    let ft = de80_feats[i];
    let st_n = mc.cleanName((ft.properties && ft.properties.STAAT_NAME) || "");
    let rg_n = mc.cleanName((ft.properties && ft.properties.REG_NAME) || "");
    let g_d = await mc.cleanSimpleGeom(ft.geometry);
    if (!g_d) continue;
    let [en_d, endo_d] = de80_en[rg_n] || [rg_n, rg_n];
    if (nonpru_states.has(st_n)) {
      let ivs_d = [
        { t_start: ts(1815), t_end: ts(1871, 1, 18), geom: g_d, name: en_d, endonym: endo_d, adm_level: 1, source: de80_src, allow_large_constituent: true },
        { t_start: ts(1871, 1, 18), t_end: ts(1919), geom: g_d, name: en_d, endonym: endo_d, adm_level: 2, source: de80_src }
      ];
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE80_SUB", `${st_n}_${rg_n}`), ivs_d, proxy, meta);
    } else if (st_n === "Elsaß-Lothringen") {
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE80_EL", rg_n), [
        { t_start: ts(1871, 5, 10), t_end: ts(1918, 11, 11), geom: g_d, name: en_d, endonym: endo_d, adm_level: 2, source: de80_src }
      ], proxy, meta);
    } else if (st_n === "Preußen" && han_names.has(rg_n)) {
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE_HAN", rg_n), [
        { t_start: ts(1815), t_end: ts(1866, 9, 20), geom: g_d, name: en_d, endonym: endo_d, adm_level: 1, source: de80_src }
      ], proxy, meta);
    } else if (st_n === "Preußen" && rg_n === "Schleswig") {
      let sch_ids = new Set([368, 369, 370, 371, 374, 375, 376, 377, 378]);
      let hol_ids = new Set([379, 380, 381, 386, 387, 388, 389, 390, 392, 393, 395]);
      let sch_gs = [];
      let hol_gs = [];
      for (let x = 0; x < de71_feats.length; x++) {
        let fid = Number((de71_feats[x].properties && de71_feats[x].properties.ID) || 0);
        if (sch_ids.has(fid)) {
          let gs = await mc.cleanSimpleGeom(de71_feats[x].geometry);
          if (gs) sch_gs.push(gs);
        } else if (hol_ids.has(fid)) {
          let gs = await mc.cleanSimpleGeom(de71_feats[x].geometry);
          if (gs) hol_gs.push(gs);
        }
      }
      let sch_g = await mc.unionGeoms(sch_gs);
      let hol_g = await mc.unionGeoms(hol_gs);
      if (sch_g) {
        let ivs_sch = [
          { t_start: ts(1536), t_end: ts(1658), geom: sch_g, name: "Duchy of Schleswig", endonym: "Hertugdømmet Slesvig / Herzogtum Schleswig", adm_level: 1, source: de80_src, allow_large_constituent: true },
          { t_start: ts(1658), t_end: ts(1721), geom: sch_g, name: "Duchy of Schleswig", endonym: "Hertugdømmet Slesvig / Herzogtum Schleswig", adm_level: 1, source: de80_src, allow_large_constituent: true },
          { t_start: ts(1721), t_end: ts(1864, 10, 30), geom: sch_g, name: "Duchy of Schleswig", endonym: "Hertugdømmet Slesvig / Herzogtum Schleswig", adm_level: 1, source: de80_src, allow_large_constituent: true },
          { t_start: ts(1864, 10, 30), t_end: ts(1867), geom: sch_g, name: "Duchy of Schleswig", endonym: "Herzogtum Schleswig", adm_level: 1, source: de80_src, allow_large_constituent: true }
        ];
        await mc.resolveAndAppend(out, excluded, "MAG_DE_SCHLESWIG", ivs_sch, proxy, meta);
      }
      if (hol_g) {
        await mc.resolveAndAppend(out, excluded, "MAG_DE_HOLSTEIN", [
          { t_start: ts(1815), t_end: ts(1867), geom: hol_g, name: "Duchy of Holstein", endonym: "Herzogtum Holstein", adm_level: 1, source: de80_src, allow_large_constituent: true }
        ], proxy, meta);
      }
    }
  }

  let de71_src = sc.cleanSourceString(meta.sources.de_mpidr_1871);
  let de_state_grp = new Map();
  for (let i = 0; i < de71_feats.length; i++) {
    let ld = Number((de71_feats[i].properties && de71_feats[i].properties.LAND) || 0);
    let g71 = await mc.cleanSimpleGeom(de71_feats[i].geometry);
    if (g71) {
      if (!de_state_grp.has(ld)) de_state_grp.set(ld, []);
      de_state_grp.get(ld).push(g71);
    }
  }
  let de_minor_states = tables.de_minor_states || {};
  for (let ld_str of Object.keys(de_minor_states).sort((a, b) => Number(a) - Number(b))) {
    let ld_code = Number(ld_str);
    let [s_en, s_end] = de_minor_states[ld_str];
    let gs_m = de_state_grp.get(ld_code) || [];
    let ug_m = await mc.unionGeoms(gs_m);
    if (!ug_m) continue;
    let t0_m = ts(1815);
    if (ld_code === 11000) {
      t0_m = ts(1863, 1, 1);
    } else if (ld_code === 14100) {
      t0_m = ts(1826, 11, 15);
    } else if (ld_code === 12200) {
      t0_m = ts(1871, 1, 18);
    }
    let t1_m = (ld_code === 5400) ? ts(1876) : ts(1919);
    await mc.resolveAndAppend(out, excluded, `MAG_DE71_ST_${ld_code}`, [
      { t_start: t0_m, t_end: t1_m, geom: ug_m, name: s_en, endonym: s_end, adm_level: 1, source: de71_src, allow_large_constituent: true }
    ], proxy, meta);
  }

  let de_fed_adm1 = tables.de_fed_adm1 || {};
  for (let ld_str of Object.keys(de_fed_adm1).sort((a, b) => Number(a) - Number(b))) {
    let ld_code = Number(ld_str);
    let [s_en, s_end] = de_fed_adm1[ld_str];
    let gs_m = de_state_grp.get(ld_code) || [];
    let ug_m = await mc.unionGeoms(gs_m);
    if (ug_m) {
      await mc.resolveAndAppend(out, excluded, `MAG_DE71_IMP_${ld_code}`, [
        { t_start: ts(1871, 1, 18), t_end: ts(1919), geom: ug_m, name: s_en, endonym: s_end, adm_level: 1, source: de71_src }
      ], proxy, meta);
    }
  }

  // Dalmatia pre-1815
  let ohm_hu_all = mc.loadGeojsonFeatures(mc.findGeojson("ohm_hungary_croatia_transylvania_counties_frontier_1699_1922_wgs84.geojson"));
  let dalm_gs = [];
  for (let i = 0; i < ohm_hu_all.length; i++) {
    if (mc.cleanName((ohm_hu_all[i].properties && ohm_hu_all[i].properties.name) || "") === "Kingdom of Dalmatia") {
      let g = await mc.cleanSimpleGeom(ohm_hu_all[i].geometry);
      if (g) dalm_gs.push(g);
    }
  }
  let ohm_src = sc.cleanSourceString(meta.sources.ah_ohm_counties);
  let dalm_u = await mc.unionGeoms(dalm_gs);
  if (dalm_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_DALMATIA_PRE1815", [
      { t_start: ts(1450), t_end: ts(1797, 10, 17), geom: dalm_u, name: "Venetian Dalmatia", endonym: "Dalmazia Veneta", adm_level: 1, source: ohm_src, state_id_override: 1995, allow_large_constituent: true },
      { t_start: ts(1797, 10, 17), t_end: ts(1805, 12, 26), geom: dalm_u, name: "Kingdom of Dalmatia", endonym: "Königreich Dalmatien", adm_level: 1, source: ohm_src, state_id_override: 3867, allow_large_constituent: true },
      { t_start: ts(1805, 12, 26), t_end: ts(1815, 6, 9), geom: dalm_u, name: "Dalmatia (Illyrian Provinces)", endonym: "Dalmatie", adm_level: 1, source: ohm_src, allow_large_constituent: true }
    ], proxy, meta);
  }

  // Napoleonic / Confederation of the Rhine Bridge (1806-1815)
  let t_nap0 = ts(1806, 8, 6);
  let t_nap1 = ts(1815, 6, 9);
  let warsaw_u = await unionFile("ihpan_duchy_of_warsaw_1811_departments.geojson");
  let sgf_1801_u = await unionFile("sgf_france_dep_histo.geojson", (arg0_ft) => arg0_ft.properties && Number(arg0_ft.properties.ANNEE_GEOGRAPHIE) === 1801.0);
  let nap_excl_u = await mc.unionGeoms([warsaw_u, sgf_1801_u, ch_u]);
  let pol_5153_1810 = await mc.getPolityGeom(proxy, 5153, ts(1810, 6, 1));
  let pol_5822_1810 = await mc.getPolityGeom(proxy, 5822, ts(1810, 6, 1));
  let pol_5820_1810 = await mc.getPolityGeom(proxy, 5820, ts(1810, 6, 1));
  let pol_5821_1810 = await mc.getPolityGeom(proxy, 5821, ts(1810, 6, 1));
  let pol_5878_1810 = await mc.getPolityGeom(proxy, 5878, ts(1810, 6, 1));
  let pru_5_set = new Set(["Brandenburg", "Pommern", "Westpreußen", "Ostpreußen", "Schlesien"]);

  if (pol_5153_1810) {
    let seen_nap_pru = new Set();
    let pru_ex_1810 = await mc.unionGeoms([warsaw_u, pol_5878_1810]);
    let list_p = (hg_by_src["248"] || []).concat(hg_by_src["251"] || []);
    for (let i = 0; i < list_p.length; i++) {
      let ft_p = list_p[i];
      let raw_p = mc.cleanName((ft_p.properties || ft_p).name || "");
      if (!pru_5_set.has(raw_p) || seen_nap_pru.has(raw_p)) continue;
      let gp = await mc.cleanSimpleGeom(ft_p.geometry);
      if (!gp) continue;
      seen_nap_pru.add(raw_p);
      let gp_c = await mc.diffGeom(await mc.clipGeom(gp, pol_5153_1810), pru_ex_1810);
      if (gp_c && (await approxKm2(gp_c)) >= 150.0) {
        let [p_en, p_end] = hgNmFn(ft_p, "DE_PRU_P1");
        await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE_NAP_PRU", raw_p), [
          { t_start: t_nap0, t_end: t_nap1, geom: gp_c, name: p_en, endonym: p_end, adm_level: 1, source: de80_src, allow_large_constituent: true }
        ], proxy, meta);
      }
      if (raw_p === "Brandenburg") {
        let lus_1810 = await mc.diffGeom(await mc.diffGeom(await mc.clipGeom(gp, GeosFramework.makeBox(13.0, 51.0, 15.3, 52.3)), pol_5153_1810), warsaw_u);
        if (lus_1810 && (await approxKm2(lus_1810)) >= 150.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_DE_NAP_LOWER_LUSATIA", [
            { t_start: t_nap0, t_end: t_nap1, geom: lus_1810, name: "Margraviate of Lower Lusatia", endonym: "Markgrafschaft Niederlausitz", adm_level: 1, source: de80_src, allow_large_constituent: true }
          ], proxy, meta);
        }
      } else if (raw_p === "Westpreußen" && pol_5878_1810) {
        let danzig_1810 = await mc.clipGeom(gp, pol_5878_1810);
        if (danzig_1810 && (await approxKm2(danzig_1810)) >= 80.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_DE_NAP_DANZIG", [
            { t_start: ts(1807, 7, 9), t_end: ts(1814, 1, 2), geom: danzig_1810, name: "Free City of Danzig", endonym: "Freie Stadt Danzig", adm_level: 1, source: de80_src, state_id_override: 5878, allow_large_constituent: true }
          ], proxy, meta);
        }
      } else if (raw_p === "Pommern") {
        let sv_pom = await mc.diffGeom(await mc.diffGeom(await mc.clipGeom(gp, GeosFramework.makeBox(12.0, 53.5, 14.3, 54.8)), pol_5153_1810), warsaw_u);
        if (sv_pom && (await approxKm2(sv_pom)) >= 80.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_DE_NAP_SWEDISH_POM", [
            { t_start: t_nap0, t_end: t_nap1, geom: sv_pom, name: "Swedish Pomerania", endonym: "Svenska Pommern / Schwedisch-Pommern", adm_level: 1, source: de80_src, allow_large_constituent: true }
          ], proxy, meta);
        }
      }
    }
  }

  let aut_nap_excl = await mc.unionGeoms([cz_u, carp_u, dalm_u, it15_u]);
  let aut_nap_feats = [
    ["Erzherzogtum Österreich unter der Enns", "135", "Lower Austria", "Erzherzogtum Österreich unter der Enns", true],
    ["Erzherzogtum Österreich ob der Enns", "129", "Upper Austria", "Erzherzogtum Österreich ob der Enns", true],
    ["Herzogtum Steiermark", "135", "Duchy of Styria", "Herzogtum Steiermark", false],
    ["Königreich Illyrien", "129", "Duchy of Carinthia", "Herzogtum Kärnten", false],
    ["Gefürstete Grafschaft Tirol mit dem Lande Vorarlberg", "132", "Tyrol and Vorarlberg", "Grafschaft Tirol", false]
  ];
  for (let i = 0; i < aut_nap_feats.length; i++) {
    let [raw_a, sid_a, en_a, end_a, clip_5822] = aut_nap_feats[i];
    let list_a = hg_by_src[sid_a] || [];
    for (let x = 0; x < list_a.length; x++) {
      let ft_a = list_a[x];
      if (mc.cleanName((ft_a.properties || ft_a).name || "") !== raw_a) continue;
      let ga = await mc.cleanSimpleGeom(ft_a.geometry);
      if (!ga) continue;
      let ga_c = await mc.diffGeom(ga, aut_nap_excl);
      if (clip_5822 && pol_5822_1810) ga_c = await mc.clipGeom(ga_c, pol_5822_1810);
      if (raw_a === "Königreich Illyrien" && ga_c) {
        let ga_at = pol_5822_1810 ? await mc.clipGeom(ga_c, pol_5822_1810) : null;
        let ga_fr = pol_5820_1810 ? await mc.clipGeom(ga_c, pol_5820_1810) : null;
        if (ga_at && (await approxKm2(ga_at)) >= 150.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_AH_NAP_CARINTHIA_AT", [
            { t_start: t_nap0, t_end: t_nap1, geom: ga_at, name: "Duchy of Carinthia", endonym: "Herzogtum Kärnten", adm_level: 1, source: de80_src, state_id_override: 5822, allow_large_constituent: true }
          ], proxy, meta);
        }
        if (ga_fr && (await approxKm2(ga_fr)) >= 150.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_AH_NAP_ILLYRIAN_PROVS", [
            { t_start: ts(1809, 10, 14), t_end: t_nap1, geom: ga_fr, name: "Illyrian Provinces", endonym: "Provinces illyriennes", adm_level: 1, source: de80_src, state_id_override: 5820, allow_large_constituent: true }
          ], proxy, meta);
        }
        break;
      }
      if (raw_a === "Gefürstete Grafschaft Tirol mit dem Lande Vorarlberg" && ga_c && pol_5821_1810) {
        let ga_aa = await mc.clipGeom(ga_c, pol_5821_1810);
        if (ga_aa && (await approxKm2(ga_aa)) >= 150.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_AH_NAP_ALTO_ADIGE", [
            { t_start: ts(1810, 2, 28), t_end: t_nap1, geom: ga_aa, name: "Alto Adige", endonym: "Dipartimento dell'Alto Adige", adm_level: 1, source: de80_src, state_id_override: 5821, allow_large_constituent: true }
          ], proxy, meta);
        }
        ga_c = await mc.diffGeom(ga_c, pol_5821_1810);
      }
      if (ga_c && (await approxKm2(ga_c)) >= 150.0) {
        await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_AH_NAP", raw_a), [
          { t_start: t_nap0, t_end: t_nap1, geom: ga_c, name: en_a, endonym: end_a, adm_level: 1, source: de80_src, allow_large_constituent: true }
        ], proxy, meta);
      }
      break;
    }
  }

  for (let i = 0; i < de80_feats.length; i++) {
    let ft_d = de80_feats[i];
    let st_n = mc.cleanName((ft_d.properties && ft_d.properties.STAAT_NAME) || "");
    let rg_n = mc.cleanName((ft_d.properties && ft_d.properties.REG_NAME) || "");
    if (!(nonpru_states.has(st_n) || (st_n === "Preußen" && han_names.has(rg_n)))) continue;
    let gd = await mc.cleanSimpleGeom(ft_d.geometry);
    if (!gd) continue;
    let gd_c = nap_excl_u ? ((await mc.diffGeom(gd, nap_excl_u)) || gd) : gd;
    if (gd_c && (await approxKm2(gd_c)) >= 80.0) {
      let [en_d, endo_d] = de80_en[rg_n] || [rg_n, rg_n];
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE_NAP80", `${st_n}_${rg_n}`), [
        { t_start: t_nap0, t_end: t_nap1, geom: gd_c, name: en_d, endonym: endo_d, adm_level: 1, source: de80_src, allow_large_constituent: true }
      ], proxy, meta);
    }
  }

  let nap_hg_specs = [
    ["248", new Set(["Jülich-Kleve-Berg", "Niederrhein"])],
    ["251", new Set(["Westfalen", "Sachsen"])],
    ["162", new Set(["Sachsen-Coburg-Saalfeld", "Sachsen-Gotha-Altenburg", "Sachsen-Hildburghausen", "Sachsen-Meiningen"])],
    ["166", new Set(["Hohenzollern-Hechingen", "Hohenzollern-Sigmaringen"])],
    ["167", new Set(["Anhalt-Dessau", "Anhalt-Köthen"])],
    ["168", new Set(["Anhalt-Bernburg"])],
    ["171", new Set(["Hessen-Kassel", "Hessen-Darmstadt", "Nassau", "Frankfurt", "Hessen-Homburg"])],
    ["172", new Set(["Bergedorf", "Lippe-Detmold", "Schaumburg-Lippe", "Lauenburg"])],
    ["173", new Set(["Waldeck"])],
    ["242", new Set(["Fürstentum Birkenfeld", "Fürstentum Lübeck"])]
  ];
  for (let i = 0; i < nap_hg_specs.length; i++) {
    let [sid_r, raw_targets] = nap_hg_specs[i];
    let list_r = hg_by_src[sid_r] || [];
    for (let x = 0; x < list_r.length; x++) {
      let ft_r = list_r[x];
      let rn_r = mc.cleanName((ft_r.properties || ft_r).name || "");
      if (!raw_targets.has(rn_r)) continue;
      let gr = await mc.cleanSimpleGeom(ft_r.geometry);
      if (!gr) continue;
      let gr_c = nap_excl_u ? ((await mc.diffGeom(gr, nap_excl_u)) || gr) : gr;
      if (gr_c && (await approxKm2(gr_c)) >= 50.0) {
        let [r_en, r_end] = hgNmFn(ft_r, (sid_r === "248" || sid_r === "251") ? "DE_PRU_P1" : "DE_CONF_NAP");
        await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE_NAP_HG", `${sid_r}_${rn_r}`), [
          { t_start: t_nap0, t_end: t_nap1, geom: gr_c, name: r_en, endonym: r_end, adm_level: 1, source: de80_src, allow_large_constituent: true }
        ], proxy, meta);
      }
    }
  }
  let hol_nap_ids = new Set([379, 380, 381, 386, 387, 388, 389, 390, 392, 393, 395]);
  let hol_nap_gs = [];
  for (let i = 0; i < de71_feats.length; i++) {
    if (hol_nap_ids.has(Number((de71_feats[i].properties && de71_feats[i].properties.ID) || 0))) {
      let gs = await mc.cleanSimpleGeom(de71_feats[i].geometry);
      if (gs) hol_nap_gs.push(gs);
    }
  }
  let hol_nap_u = await mc.unionGeoms(hol_nap_gs);
  if (hol_nap_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_DE_NAP_HOLSTEIN", [
      { t_start: t_nap0, t_end: t_nap1, geom: hol_nap_u, name: "Duchy of Holstein", endonym: "Herzogtum Holstein", adm_level: 1, source: de71_src, allow_large_constituent: true }
    ], proxy, meta);
  }
  for (let ld_str of Object.keys(de_minor_states).sort((a, b) => Number(a) - Number(b))) {
    let ld_code = Number(ld_str);
    if (ld_code === 11000 || ld_code === 14100) continue;
    let [s_en, s_end] = de_minor_states[ld_str];
    let ug_m = await mc.unionGeoms(de_state_grp.get(ld_code) || []);
    if (ug_m) {
      await mc.resolveAndAppend(out, excluded, `MAG_DE_NAP71_${ld_code}`, [
        { t_start: t_nap0, t_end: t_nap1, geom: ug_m, name: s_en, endonym: s_end, adm_level: 1, source: de71_src, allow_large_constituent: true }
      ], proxy, meta);
    }
  }

  // Ottoman Hungary & Banat Eyalets (1541-1718)
  let ohm_ott_hu = mc.loadGeojsonFeatures(mc.findGeojson("ohm_ottoman_balkans_eyalets_vilayets_sanjaks_1650_1913_wgs84.geojson"));
  let ott_balk_gs = [];
  for (let i = 0; i < ohm_ott_hu.length; i++) {
    let nm_o = mc.cleanName((ohm_ott_hu[i].properties && ohm_ott_hu[i].properties.name) || "").toLowerCase();
    if (nm_o.indexOf("bosnia") !== -1 || nm_o.indexOf("rumelia") !== -1) {
      let g = await mc.cleanSimpleGeom(ohm_ott_hu[i].geometry);
      if (g) ott_balk_gs.push(g);
    }
  }
  let ott_balk_1650_u = await mc.unionGeoms(ott_balk_gs);
  let ott_carp_1600 = await clipU(carp_u, pol_4090_1600);
  let ott_carp_1700 = await clipU(await clipU(carp_u, pol_4090_1700), GeosFramework.makeBox(19.9, 44.5, 23.2, 46.5));
  if (ott_balk_1650_u) {
    if (ott_carp_1600) ott_carp_1600 = await mc.diffGeom(ott_carp_1600, ott_balk_1650_u);
    if (ott_carp_1700) ott_carp_1700 = await mc.diffGeom(ott_carp_1700, ott_balk_1650_u);
  }
  let ott_hu_src = sc.cleanSourceString(meta.sources.ottoman_hungary);
  let hu_1683_path = mc.findGeojson("hungary_ottoman_1683.geojson");
  let hu_1683_by_nm = {};
  if (hu_1683_path) {
    let hu_1683_feats = await mc.loadGeojsonFeatures(hu_1683_path);
    for (let i = 0; i < hu_1683_feats.length; i++) {
      let ft = hu_1683_feats[i];
      let unm = mc.cleanName((ft.properties && ft.properties.name) || "");
      let ug = await mc.cleanSimpleGeom(ft.geometry);
      if (unm && ug) {
        let ug_clean = ott_balk_1650_u ? await mc.diffGeom(ug, ott_balk_1650_u) : ug;
        if (ug_clean && (await approxKm2(ug_clean)) >= 100.0) hu_1683_by_nm[unm] = ug_clean;
      }
    }
  }
  let budin_g = hu_1683_by_nm["Budin Eyalet"] || null;
  let egri_g = hu_1683_by_nm["Eğri Eyalet"] || null;
  let kanije_g = hu_1683_by_nm["Kanije Eyalet"] || null;
  let temes_1600 = hu_1683_by_nm["Temeşvar Eyalet"] || (ott_carp_1600 ? await clipU(ott_carp_1600, banat_u) : null);
  let uyvar_g = hu_1683_by_nm["Uyvar Eyalet"] || null;
  let varat_g = hu_1683_by_nm["Varat Eyalet"] || null;

  if (budin_g || egri_g || kanije_g || temes_1600) {
    let budin_pre = await mc.unionGeoms([budin_g, egri_g, kanije_g].filter(Boolean));
    let ivs_bud = [];
    if (budin_pre && (await approxKm2(budin_pre)) >= 150.0) {
      ivs_bud.push({ t_start: ts(1541, 8, 29), t_end: ts(1596, 10, 13), geom: budin_pre, name: "Budin Eyalet", endonym: "Budin Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 });
    }
    let budin_mid = await mc.unionGeoms([budin_g, kanije_g].filter(Boolean));
    if (budin_mid && (await approxKm2(budin_mid)) >= 150.0) {
      ivs_bud.push({ t_start: ts(1596, 10, 13), t_end: ts(1600, 10, 20), geom: budin_mid, name: "Budin Eyalet", endonym: "Budin Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 });
    }
    if (budin_g && (await approxKm2(budin_g)) >= 150.0) {
      ivs_bud.push({ t_start: ts(1600, 10, 20), t_end: ts(1699, 1, 26), geom: budin_g, name: "Budin Eyalet", endonym: "Budin Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 });
    }
    if (ivs_bud.length > 0) await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_BUDIN", ivs_bud, proxy, meta);
    if (egri_g && (await approxKm2(egri_g)) >= 150.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_EGRI", [
        { t_start: ts(1596, 10, 13), t_end: ts(1699, 1, 26), geom: egri_g, name: "Eğri Eyalet", endonym: "Eğri Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 }
      ], proxy, meta);
    }
    if (kanije_g && (await approxKm2(kanije_g)) >= 150.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_KANIJE", [
        { t_start: ts(1600, 10, 20), t_end: ts(1699, 1, 26), geom: kanije_g, name: "Kanije Eyalet", endonym: "Kanije Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 }
      ], proxy, meta);
    }
    if (varat_g && (await approxKm2(varat_g)) >= 150.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_VARAT", [
        { t_start: ts(1660, 8, 27), t_end: ts(1692, 6, 5), geom: varat_g, name: "Varat Eyalet", endonym: "Varat Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 }
      ], proxy, meta);
    }
    if (uyvar_g && (await approxKm2(uyvar_g)) >= 150.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_UYVAR", [
        { t_start: ts(1663, 9, 25), t_end: ts(1685, 8, 19), geom: uyvar_g, name: "Uyvar Eyalet", endonym: "Uyvar Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 }
      ], proxy, meta);
    }
    let ivs_tem = [];
    if (temes_1600 && (await approxKm2(temes_1600)) >= 150.0) {
      ivs_tem.push({ t_start: ts(1552, 7, 27), t_end: ts(1699, 1, 26), geom: temes_1600, name: "Temeşvar Eyalet", endonym: "Temeşvar Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 });
    }
    if (ott_carp_1700 && (await approxKm2(ott_carp_1700)) >= 150.0) {
      ivs_tem.push({ t_start: ts(1699, 1, 26), t_end: ts(1718, 7, 21), geom: ott_carp_1700, name: "Temeşvar Eyalet", endonym: "Temeşvar Eyâleti", adm_level: 1, source: ott_hu_src, state_id_override: 4090 });
    }
    if (ivs_tem.length > 0) await mc.resolveAndAppend(out, excluded, "MAG_OTT_HU_TEMESVAR", ivs_tem, proxy, meta);
  }

  // Bohemian Crown Lands
  let cz_em_feats = mc.loadGeojsonFeatures(mc.findGeojson("cz_1921_zeme.geojson"));
  let cz_em_nm = {
    "Čechy": ["Kingdom of Bohemia", "České království"],
    "Morava": ["Margraviate of Moravia", "Markrabství moravské"],
    "Slezsko": ["Duchy of Silesia", "České Slezsko"]
  };
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    cz_em_feats, "MAG_CZ_HAB", ts(1526), ts(1815), 1, "cz_hgis",
    (arg0_ft) => cz_em_nm[mc.cleanName((arg0_ft.properties && arg0_ft.properties.NAZEV) || "")] || null,
    null, null, null, null, null, true
  );

  //Return statement
  return {
    carp_u: carp_u,
    ch_u: ch_u,
    cz_u: cz_u,
    de_rb_map: de_rb_map,
    de_st_map: de_st_map,
    plc_u: plc_u,
    unionFile: unionFile
  };
}

module.exports = {
  extractCentralPartA: extractCentralPartA
};
