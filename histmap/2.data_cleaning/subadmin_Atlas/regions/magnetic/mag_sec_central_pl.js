//Import libraries
let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");
let part_a = require("./mag_sec_central_pl_a.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

/**
 * Extracts HRE, Germany, Austria-Hungary, Czechoslovakia, Poland across 1500-1992.
 * @alias magnetic.mag_sec_central_pl.extractCentralEuropeAndPoland
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractCentralEuropeAndPoland (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let ctx_a = await part_a.extractCentralPartA(out, excluded, proxy, meta);
  let cz_u = ctx_a.cz_u;
  let de_rb_map = ctx_a.de_rb_map;
  let de_st_map = ctx_a.de_st_map;
  let tables = mc.getMagneticTables();
  let ts = lib.ts;
  let unionFile = ctx_a.unionFile;

  // Oxford HRE Territories (1500-1648 & 1648-1806 ADM2)
  let hre_pre = mc.loadGeojsonFeatures(mc.findGeojson("hre_oxford_pre1648_territories.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    hre_pre, "MAG_HRE_PRE", ts(1500), ts(1648), 2, "hre_oxford",
    (arg0_ft) => {
      let raw = (arg0_ft.properties && arg0_ft.properties.UnitName) || "";
      let rl = raw.toLowerCase();
      if (rl.indexOf("unincorporated") !== -1 || rl.indexOf("imperial italy") !== -1) return null;
      let nm = mc.cleanName(raw);
      return [nm, nm];
    },
    null, null, null, null, null, true
  );
  let hre_post = mc.loadGeojsonFeatures(mc.findGeojson("hre_oxford_post1648_territories_confessions.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    hre_post, "MAG_HRE_POST", ts(1648), ts(1806), 2, "hre_oxford",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.Name) || "");
      let nml = nm.toLowerCase();
      if (!nm || nml.indexOf("unincorporated") !== -1 || nml.indexOf("ecclesiastical territory") !== -1) return null;
      if (nm === "Saxe-Ernistine territory") return ["Saxe-Ernestine Duchies", "Ernestinische Herzogtümer"];
      if (nm === "Duchy of Mecklengburg-Gustrow") return ["Duchy of Mecklenburg-Güstrow", "Herzogtum Mecklenburg-Güstrow"];
      return [nm, nm];
    },
    null, null, null, null, null, true
  );

  // German Empire 1871 States & 1880/1914 Regierungsbezirke
  let deStNm = (arg0_ft) => {
    let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.STAAT_NAME) || "");
    return de_st_map[raw] ? [de_st_map[raw].name, de_st_map[raw].endonym] : [raw, raw];
  };
  let deRbNm = (arg0_ft) => {
    let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.REG_NAME) || "");
    return de_rb_map[raw] ? [de_rb_map[raw].name, de_rb_map[raw].endonym] : [`${raw} Region`, `Regierungsbezirk ${raw}`];
  };
  let de_1871 = mc.loadGeojsonFeatures(mc.findGeojson("hgis_german_empire_1871_states.geojson"));
  await mc.addSingleLayer(out, excluded, proxy, meta, de_1871, "MAG_DE_1871_ST", ts(1871), ts(1919), 1, "de_empire_1871", deStNm, null, null, null, null, null, true);
  let de_1880 = mc.loadGeojsonFeatures(mc.findGeojson("eu_hist_germany_1880.geojson"));
  await mc.addSingleLayer(out, excluded, proxy, meta, de_1880, "MAG_DE_1880_RB", ts(1871), ts(1900), 2, "de_empire_1871", deRbNm, null, null, null, null, null, true);
  let de_1914 = mc.loadGeojsonFeatures(mc.findGeojson("eu_hist_germany_1914.geojson"));
  await mc.addSingleLayer(out, excluded, proxy, meta, de_1914, "MAG_DE_1914_RB", ts(1900), ts(1919), 2, "de_empire_1871", deRbNm, null, null, null, null, null, true);

  // Weimar & German Reich 1919-1945 + Free City of Danzig
  let ceded_1919 = new Set(["oberelsaß", "unterelsaß", "lothringen", "posen", "bromberg", "danzig", "marienwerder"]);
  let weimar_pol = await mc.getPolityGeom(proxy, 7049, ts(1925, 6, 1));
  let danzig_pol_30 = await mc.getPolityGeom(proxy, 7122, ts(1930, 6, 1));
  let de_weimar_feats = de_1914.filter((arg0_ft) => {
    let p = arg0_ft.properties || {};
    return !ceded_1919.has(mc.cleanName(p.REG_NAME || "").toLowerCase()) &&
      mc.cleanName(p.STAAT_NAME || "").toLowerCase() !== "elsaß-lothringen";
  });
  for (let i = 0; i < de_1914.length; i++) {
    let ft_dz = de_1914[i];
    if (mc.cleanName((ft_dz.properties && ft_dz.properties.REG_NAME) || "").toLowerCase() === "danzig" && danzig_pol_30) {
      let g_dz = await mc.clipGeom(await mc.cleanSimpleGeom(ft_dz.geometry), danzig_pol_30);
      if (g_dz && (await approxKm2(g_dz)) >= 80.0) {
        await mc.resolveAndAppend(out, excluded, "MAG_DE_DANZIG_IW", [
          { t_start: ts(1920, 11, 15), t_end: ts(1939, 9, 1), geom: g_dz, name: "Free City of Danzig", endonym: "Freie Stadt Danzig", adm_level: 1, source: sc.cleanSourceString(meta.sources.de_empire_1871), state_id_override: 7122, allow_large_constituent: true }
        ], proxy, meta);
      }
      break;
    }
  }
  let thuringia_names = new Set([
    "sachsen-weimar-eisenach", "sachsen-meiningen", "sachsen-altenburg",
    "sachsen-coburg-gotha", "sachsen-coburg und gotha",
    "schwarzburg-rudolstadt", "schwarzburg-sondershausen",
    "reuss älterer linie", "reuss jüngerer linie",
    "reuß ältere linie (reuß-greiz)", "reuß jüngere linie (reuß-schleiz)"
  ]);
  let st_weimar = new Map();
  for (let i = 0; i < de_1871.length; i++) {
    let ft = de_1871[i];
    let sn = mc.cleanName((ft.properties && ft.properties.STAAT_NAME) || "");
    if (!sn || sn.toLowerCase() === "elsaß-lothringen") continue;
    if (thuringia_names.has(sn.toLowerCase())) sn = "Thüringen";
    let g_w = await mc.cleanSimpleGeom(ft.geometry);
    if (!g_w) continue;
    if (weimar_pol) {
      g_w = await mc.clipGeom(g_w, weimar_pol);
      if (!g_w) continue;
    }
    if (!st_weimar.has(sn)) st_weimar.set(sn, []);
    st_weimar.get(sn).push(g_w);
  }
  for (let sn of Array.from(st_weimar.keys()).sort()) {
    let ug_w = await mc.unionGeoms(st_weimar.get(sn));
    if (!ug_w || (await approxKm2(ug_w)) < 80.0) continue;
    let s_info = de_st_map[sn];
    let en_s = s_info ? s_info.name : sn;
    let end_s = s_info ? s_info.endonym : sn;
    let iv = {
      t_start: ts(1919), t_end: ts(1945), geom: ug_w, name: en_s, endonym: end_s,
      adm_level: 1, source: sc.cleanSourceString(meta.sources.de_empire_1871), allow_large_constituent: true
    };
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_DE_WR_ST", en_s), [iv], proxy, meta);
  }
  await mc.addSingleLayer(out, excluded, proxy, meta, de_weimar_feats, "MAG_DE_WR_RB", ts(1919), ts(1945), 2, "de_empire_1871", deRbNm, null, null, null, null, null, true);

  // Cold War FRG & GDR (1949-1990 BKG)
  let gdr_map = meta.bkg_gdr_bezirke;
  let frg_l_map = meta.bkg_frg_laender;
  let frg_r_map = meta.bkg_frg_regbez;
  let stg_valid = new Set(["DDR", "DEU", "XSL", "XWB", "XOB"]);
  for (let [yr, y0, y1] of [[1955, 1949, 1957], [1970, 1957, 1973], [1980, 1973, 1990]]) {
    let bkg = mc.loadGeojsonFeatures(mc.findGeojson(`de_frg_rb_gdr_bezirke_${yr}_bkg.geojson`));
    let by_land = new Map();
    let by_rb = new Map();
    for (let i = 0; i < bkg.length; i++) {
      let pr = bkg[i].properties || {};
      let stg = String(pr.STG || "");
      if (!stg_valid.has(stg)) continue;
      let g = await lib.repairGeom(bkg[i].geometry);
      if (!g) continue;
      let v2 = String(pr.VGHID2_LAND_BEZIRK || "");
      let v3 = String(pr.VGHID3_REGBEZ || "");
      if ((stg === "DDR" || stg === "XOB") && gdr_map[v2]) {
        if (!by_land.has(v2)) by_land.set(v2, []);
        by_land.get(v2).push(g);
      } else if (stg === "DEU" || stg === "XSL" || stg === "XWB") {
        if (frg_l_map[v2]) {
          if (!by_land.has(v2)) by_land.set(v2, []);
          by_land.get(v2).push(g);
        }
        if (frg_r_map[v3]) {
          if (!by_rb.has(v3)) by_rb.set(v3, []);
          by_rb.get(v3).push(g);
        }
      }
    }
    for (let k of Array.from(by_land.keys()).sort()) {
      let info = gdr_map[k] || frg_l_map[k];
      let iv = {
        t_start: ts(y0), t_end: ts(y1), geom: await mc.unionGeoms(by_land.get(k)),
        name: info.name, endonym: info.endonym, adm_level: 1,
        source: sc.cleanSourceString(meta.sources.de_bkg_coldwar), allow_large_constituent: k === "QSL"
      };
      await mc.resolveAndAppend(out, excluded, `MAG_DE_BKG${yr}_L_${k}`, [iv], proxy, meta);
    }
    for (let k of Array.from(by_rb.keys()).sort()) {
      let info = frg_r_map[k];
      let iv = {
        t_start: ts(y0), t_end: ts(y1), geom: await mc.unionGeoms(by_rb.get(k)),
        name: info.name, endonym: info.endonym, adm_level: 2,
        source: sc.cleanSourceString(meta.sources.de_bkg_coldwar)
      };
      await mc.resolveAndAppend(out, excluded, `MAG_DE_BKG${yr}_R_${k}`, [iv], proxy, meta);
    }
  }

  // Czechoslovakia & Czech Republic Historical (1850-1992)
  let cz1850 = mc.loadGeojsonFeatures(mc.findGeojson("cz_1850_kraje.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    cz1850, "MAG_CZ_1850", ts(1850), ts(1868), 2, "cz_hgis",
    (arg0_ft) => {
      let k = mc.cleanName((arg0_ft.properties && arg0_ft.properties.Kraj1850) || "");
      return [`${k} Circle`, `${k} kraj`];
    },
    null, null, null, null, null, true
  );
  let csr1920 = mc.loadGeojsonFeatures(mc.findGeojson("csr_1920_zupy.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    csr1920, "MAG_CS_1920", ts(1918, 10, 28), ts(1928), 1, "cz_hgis",
    (arg0_ft) => {
      let k = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NAZEV) || "");
      return [`${k} County`, `${k} župa`];
    },
    null, null, null, null, null, true
  );
  let sk_iw_u = await unionFile("csr_1949_1960_sr_kraje_1949_1960_simpl2000.geojson");
  let cz_src = sc.cleanSourceString(meta.sources.cz_hgis);
  if (sk_iw_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_SK_IW_LAND", [
      { t_start: ts(1918, 10, 28), t_end: ts(1949), geom: sk_iw_u, name: "Slovak Land", endonym: "Slovenská krajina", adm_level: 1, source: cz_src, allow_large_constituent: true }
    ], proxy, meta);
  }
  let pol_7036_1930 = await mc.getPolityGeom(proxy, 7036, ts(1930, 6, 1));
  if (pol_7036_1930) {
    let subcarp_g = await mc.diffGeom(
      await mc.clipGeom(pol_7036_1930, GeosFramework.makeBox(21.8, 47.7, 25.0, 49.5)),
      await mc.unionGeoms([cz_u, sk_iw_u])
    );
    if (subcarp_g && (await approxKm2(subcarp_g)) >= 200.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_CS_SUBCARP", [
        { t_start: ts(1919, 9, 10), t_end: ts(1939, 3, 15), geom: subcarp_g, name: "Subcarpathian Rus", endonym: "Podkarpatská Rus / Підкарпатська Русь", adm_level: 1, source: cz_src, allow_large_constituent: true }
      ], proxy, meta);
    }
  }
  let cz1921 = mc.loadGeojsonFeatures(mc.findGeojson("cz_1921_zeme.geojson"));
  let cz_land_nm = {
    "Čechy": ["Bohemia", "Země česká"],
    "Morava": ["Moravia", "Země moravská"],
    "Slezsko": ["Czech Silesia", "Země slezská"]
  };
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    cz1921, "MAG_CZ_1928", ts(1928), ts(1949), 1, "cz_hgis",
    (arg0_ft) => {
      let n = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NAZEV) || "");
      return cz_land_nm[n] || [n, n];
    },
    null, null, null, null, null, true
  );
  let cz_kr_en = meta.cz_sk_kraje_en;
  let cz_kr_specs = [
    ["csr_1949_1960_kraje_1950_naki_simpl2000.geojson", "kraj_nazev", 1949, 1960, "CS_K49"],
    ["csr_1949_1960_sr_kraje_1949_1960_simpl2000.geojson", null, 1949, 1960, "SK_K49"],
    ["csr_1960_1990_kraje_1961_naki_simpl2400.geojson", "NAZ_kraj", 1960, 1993, "CS_K60"],
    ["csr_1960_1990_sr_kraje_1960_1990.geojson", null, 1960, 1993, "SK_K60"]
  ];
  for (let i = 0; i < cz_kr_specs.length; i++) {
    let [fn, kprop, y0, y1, tag] = cz_kr_specs[i];
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    if (feats.length > 0 && (!kprop || feats[0].properties[kprop] === undefined)) {
      let keys = Object.keys(feats[0].properties || {});
      kprop = keys.find((arg0_k) => {
        let kl = arg0_k.toLowerCase();
        return kl.indexOf("naz") !== -1 || kl.indexOf("name") !== -1 || kl.indexOf("kraj") !== -1;
      }) || keys[0];
    }
    let kp_use = kprop;
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_${tag}`, ts(y0), ts(y1), 1, "cz_hgis",
      (arg0_ft) => {
        let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties[kp_use]) || "");
        return [cz_kr_en[raw] || raw, raw];
      },
      null, null, null, null, null, true
    );
  }
  let cz1991_okr = mc.loadGeojsonFeatures(mc.findGeojson("cz_1991_okresy.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    cz1991_okr, "MAG_CZ_OKR91", ts(1960), null, 2, "cz_hgis",
    (arg0_ft) => {
      let n = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NAZEV) || "");
      return [`${n} District`, `Okres ${n}`];
    },
    null, null, null, null, null, true
  );

  // Poland & Lithuania/Baltics
  let plc_en = meta.plc_english_voivodeships;
  let plWojNm = (arg0_ft, arg1_prop) => {
    let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties[arg1_prop]) || "");
    if (!raw || raw.toLowerCase().indexOf("rosja") !== -1) return null;
    let base = raw.replace(/^(województwo|woj\.?)\s+/i, "").trim();
    let bl = base.toLowerCase();
    let tit_b = base.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    let cap_b = base.charAt(0).toUpperCase() + base.slice(1).toLowerCase();
    let en_base = plc_en[bl] || tit_b;
    if (bl.startsWith("księstwo") || bl.startsWith("książęstwo")) return [en_base, cap_b];
    return [`${en_base} Voivodeship`, `Województwo ${bl}`];
  };
  let plcMagneticFilter = async (arg0_ft) => {
    let c = await GeosFramework.centroid(arg0_ft.geometry);
    return Boolean(c && c.coordinates[0] < 27.2 && c.coordinates[1] > 48.0);
  };
  let pl_gub_map = meta.pl_gubernias_endonyms;
  let pl16_east = new Set(["ruskie", "bełskie", "podlaskie", "wołyńskie", "podolskie", "bracławskie"]);
  let war_late = new Set(["kraków", "radom", "lublin", "siedlce"]);
  let pl_layer_specs = [
    ["ihpan_ahp_16c_voivodeships.geojson", "woj_p", 1500, 1569, "PL_16C", "ihpan_medieval_plc", null],
    ["ihpan_plc_1619_voivodeships.geojson", "woj", 1450, 1569, "PL_16C_EAST", "ihpan_medieval_plc", async (arg0_ft) => (await plcMagneticFilter(arg0_ft)) && pl16_east.has(mc.cleanName((arg0_ft.properties && arg0_ft.properties.woj) || "").toLowerCase())],
    ["ihpan_plc_1619_voivodeships.geojson", "woj", 1569, 1667, "PLC_1619", "ihpan_medieval_plc", plcMagneticFilter],
    ["ihpan_duchy_of_warsaw_1811_departments.geojson", null, 1807, 1815, "PL_WAR11", "ihpan_partitions", null],
    ["ihpan_congress_poland_1816_voivodeships.geojson", "wojewodztw", 1815, 1837, "PL_CP16", "ihpan_partitions", null],
    ["ihpan_congress_poland_1830_voivodeships.geojson", "wojewodztw", 1837, 1867, "PL_CP37", "ihpan_partitions", null],
    ["ihpan_congress_poland_1867_gubernias.geojson", "gubernia", 1867, 1915, "PL_GUB67", "ihpan_partitions", null],
    ["ihpan_iirp_1921_voivodeships_stats.geojson", "wojewodztw", 1919, 1931, "PL_II21", "ihpan_iirp", null],
    ["ihpan_iirp_1931_voivodeships_stats.geojson", "wojewodztw", 1931, 1939, "PL_II31", "ihpan_iirp", null],
    ["ihpan_prl_1950_17voivodeships.geojson", "_1950_woj", 1945, 1975, "PL_PRL50", "ihpan_prl", null],
    ["ihpan_prl_1975_49voivodeships.geojson", "_1975_woj", 1975, 1999, "PL_PRL75", "ihpan_prl", null]
  ];
  for (let i = 0; i < pl_layer_specs.length; i++) {
    let [fn, prop, y0, y1, tag, src_k, flt] = pl_layer_specs[i];
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    if (feats.length > 0 && (!prop || feats[0].properties[prop] === undefined)) {
      let keys = Object.keys(feats[0].properties || {});
      prop = keys.find((arg0_k) => {
        let kl = arg0_k.toLowerCase();
        return kl.indexOf("dep") !== -1 || kl.indexOf("woj") !== -1 || kl.indexOf("naz") !== -1 || kl.indexOf("name") !== -1;
      }) || keys[0];
    }
    let p_use = prop;
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_${tag}`, ts(y0), ts(y1), 1, src_k,
      (arg0_ft) => {
        if (tag === "PL_GUB67") {
          let g = mc.cleanName((arg0_ft.properties && arg0_ft.properties[p_use]) || "");
          if (pl_gub_map[g]) return [pl_gub_map[g].name, pl_gub_map[g].endonym];
          return g ? [`${g} Governorate`, `Gubernia ${g.toLowerCase()}`] : null;
        }
        if (tag === "PL_WAR11") {
          let d = mc.cleanName((arg0_ft.properties && arg0_ft.properties[p_use]) || "");
          if (d.toLowerCase() === "warszawa") return ["Department of Warsaw", "Departament warszawski"];
          let tit_d = d.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
          return d ? [`Department of ${tit_d}`, `Departament ${d.toLowerCase()}`] : null;
        }
        return plWojNm(arg0_ft, p_use);
      },
      null, flt, null, null, null, true,
      (arg0_ft, arg1_d0, arg2_d1) => {
        if (tag === "PL_WAR11") {
          let d = mc.cleanName(((arg0_ft.properties || arg0_ft)[p_use]) || "").toLowerCase();
          return war_late.has(d) ? [ts(1809, 10, 14), ts(1815)] : [ts(1807, 7, 9), ts(1815)];
        }
        return [arg1_d0, arg2_d1];
      }
    );
  }

  // PLC 1772 Voivodeships extended to 1795-10-24
  let plc72_feats = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_plc_1772_voivodeships.geojson"));
  let plc72_g = new Map();
  let warmia_gs = [];
  for (let i = 0; i < plc72_feats.length; i++) {
    let ft = plc72_feats[i];
    let raw = mc.cleanName((ft.properties && ft.properties.pal_name) || "");
    if (raw.toLowerCase() === "księstwo kurlandzkie" || raw.toLowerCase() === "ziemia piltyńska") continue;
    if (raw.toLowerCase() === "księstwo warmińskie") {
      let wg = await mc.cleanSimpleGeom(ft.geometry);
      if (wg) warmia_gs.push(wg);
    }
    if (!(await plcMagneticFilter(ft))) continue;
    let nm_info = plWojNm(ft, "pal_name");
    if (nm_info) {
      let g = await mc.cleanSimpleGeom(ft.geometry);
      if (g) {
        let gk = `${nm_info[0]}\u0000${nm_info[1]}`;
        if (!plc72_g.has(gk)) plc72_g.set(gk, { en: nm_info[0], endo: nm_info[1], gs: [] });
        plc72_g.get(gk).gs.push(g);
      }
    }
  }
  let plc_src = sc.cleanSourceString(meta.sources.ihpan_medieval_plc);
  let plc5433_77 = await mc.getPolityGeom(proxy, 5433, ts(1777, 6, 1));
  let plc5433_94 = await mc.getPolityGeom(proxy, 5433, ts(1794, 6, 1));
  for (let gk of Array.from(plc72_g.keys()).sort()) {
    let entry = plc72_g.get(gk);
    let ug = await mc.unionGeoms(entry.gs);
    if (!ug) continue;
    let ivs = [{ t_start: ts(1667), t_end: ts(1772, 8, 5), geom: ug, name: entry.en, endonym: entry.endo, adm_level: 1, source: plc_src }];
    if (plc5433_77) {
      let c77 = await mc.clipGeom(ug, plc5433_77);
      if (c77 && (await approxKm2(c77)) >= 150.0) {
        ivs.push({ t_start: ts(1772, 8, 5), t_end: ts(1793, 1, 23), geom: c77, name: entry.en, endonym: entry.endo, adm_level: 1, source: plc_src, state_id_override: 5433 });
      }
    }
    if (plc5433_94) {
      let c94 = await mc.clipGeom(ug, plc5433_94);
      if (c94 && (await approxKm2(c94)) >= 150.0) {
        ivs.push({ t_start: ts(1793, 1, 23), t_end: ts(1795, 10, 24), geom: c94, name: entry.en, endonym: entry.endo, adm_level: 1, source: plc_src, state_id_override: 5433 });
      }
    }
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_PLC_1772", entry.en), ivs, proxy, meta);
  }

  // Prussian Provinces & Polish Partition Departments (1525-1815)
  let pru_map = meta.prussia_partition_names;
  let pru_src = sc.cleanSourceString(meta.sources.ihpan_prussia);
  let warmia_u = warmia_gs.length > 0 ? await mc.unionGeoms(warmia_gs) : null;
  let pru_west_fs = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_prussia_west_1802_provinces.geojson"));
  for (let i = 0; i < pru_west_fs.length; i++) {
    let ft = pru_west_fs[i];
    let raw = mc.cleanName((ft.properties && ft.properties.provinz) || "");
    let info = pru_map[raw] || { name: raw, endonym: raw };
    let ug = await mc.cleanSimpleGeom(ft.geometry);
    if (!ug) continue;
    let ivs = null;
    if (raw === "Ostpreussen") {
      let pre72 = warmia_u ? await mc.diffGeom(ug, warmia_u) : ug;
      ivs = [
        { t_start: ts(1525), t_end: ts(1772, 8, 5), geom: pre72, name: info.name, endonym: info.endonym, adm_level: 1, source: pru_src },
        { t_start: ts(1772, 8, 5), t_end: ts(1815), geom: ug, name: info.name, endonym: info.endonym, adm_level: 1, source: pru_src }
      ];
    } else if (raw === "Litauen") {
      ivs = [{ t_start: ts(1525), t_end: ts(1815), geom: ug, name: info.name, endonym: info.endonym, adm_level: 1, source: pru_src }];
    } else {
      ivs = [{ t_start: ts(1772, 8, 5), t_end: ts(1807, 7, 9), geom: ug, name: info.name, endonym: info.endonym, adm_level: 1, source: pru_src }];
    }
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_PRU_WEST", raw), ivs, proxy, meta);
  }
  for (let [fn_p, tag_p] of [["ihpan_prussia_south_1803_departments.geojson", "PRU_SOUTH"], ["ihpan_prussia_new_east_1806_departments.geojson", "PRU_NE"]]) {
    let fs_p = mc.loadGeojsonFeatures(mc.findGeojson(fn_p));
    for (let i = 0; i < fs_p.length; i++) {
      let ft = fs_p[i];
      let raw = mc.cleanName((ft.properties && ft.properties.departemen) || "");
      let info = pru_map[raw] || { name: raw, endonym: raw };
      let ug = await mc.cleanSimpleGeom(ft.geometry);
      if (!ug) continue;
      let t0_p = (tag_p === "PRU_SOUTH" && (raw === "Posen" || raw === "Kalisz")) ? ts(1793, 1, 23) : ts(1795, 10, 24);
      let iv = { t_start: t0_p, t_end: ts(1807, 7, 9), geom: ug, name: info.name, endonym: info.endonym, adm_level: 1, source: pru_src };
      await mc.resolveAndAppend(out, excluded, mc.slugUid(`MAG_${tag_p}`, raw), [iv], proxy, meta);
    }
  }

  // Austrian Galicia + Bukovina + West Galicia
  let gal_src = sc.cleanSourceString(meta.sources.ah_galicia_hist);
  let hab3867_77 = await mc.getPolityGeom(proxy, 3867, ts(1777, 6, 1));
  let eu_gal = mc.loadGeojsonFeatures(mc.findGeojson("eu_hist_galicia.geojson"));
  if (eu_gal.length > 0) {
    let gal_full = await mc.cleanSimpleGeom(eu_gal[0].geometry);
    let gal_77 = hab3867_77 ? await mc.clipGeom(gal_full, hab3867_77) : gal_full;
    let ivs_gal = [];
    if (gal_77) {
      ivs_gal.push({ t_start: ts(1772, 8, 5), t_end: ts(1795, 10, 24), geom: gal_77, name: "Kingdom of Galicia and Lodomeria", endonym: "Königreich Galizien und Lodomerien / Królestwo Galicji i Lodomerii", adm_level: 1, source: gal_src, allow_large_constituent: true });
    }
    ivs_gal.push({ t_start: ts(1795, 10, 24), t_end: ts(1815), geom: gal_full, name: "Kingdom of Galicia and Lodomeria", endonym: "Königreich Galizien und Lodomerien / Królestwo Galicji i Lodomerii", adm_level: 1, source: gal_src, allow_large_constituent: true });
    await mc.resolveAndAppend(out, excluded, "MAG_AH_GALICIA_1772", ivs_gal, proxy, meta);

    let buk_names = new Set(["Câmpulung", "Cernăuți", "Rădăuți", "Suceava"]);
    let ro_30_fs = mc.loadGeojsonFeatures(mc.findGeojson("rohgis_rohgis_judete_1930_wgs84.geojson"));
    let buk_gs = [];
    for (let i = 0; i < ro_30_fs.length; i++) {
      if (buk_names.has(mc.cleanName((ro_30_fs[i].properties && ro_30_fs[i].properties.Nume) || "")) && ro_30_fs[i].geometry) {
        let g = await mc.cleanSimpleGeom(ro_30_fs[i].geometry);
        if (g) buk_gs.push(g);
      }
    }
    let buk_u = await mc.unionGeoms(buk_gs);
    if (buk_u) {
      let buk_cl = await mc.diffGeom(buk_u, gal_full);
      if (buk_cl && (await approxKm2(buk_cl)) >= 200.0) {
        await mc.resolveAndAppend(out, excluded, "MAG_AH_BUKOVINA_1775", [
          { t_start: ts(1775, 5, 7), t_end: ts(1815, 6, 9), geom: buk_cl, name: "Bukovina District", endonym: "Kreis Bukowina / Distrikt Bukowina", adm_level: 1, source: gal_src, allow_large_constituent: true }
        ], proxy, meta);
      }
    }

    let hab3867_00 = await mc.getPolityGeom(proxy, 3867, ts(1800, 6, 1));
    if (hab3867_00) {
      let wgal_set = new Set(["kraków", "radom", "lublin", "siedlce"]);
      let war_fs = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_duchy_of_warsaw_1811_departments.geojson"));
      let wgal_raw = [];
      for (let i = 0; i < war_fs.length; i++) {
        if (wgal_set.has(mc.cleanName((war_fs[i].properties && war_fs[i].properties.departamen) || "").toLowerCase())) {
          let g = await mc.cleanSimpleGeom(war_fs[i].geometry);
          if (g) wgal_raw.push(g);
        }
      }
      let wgal_u = await mc.unionGeoms(wgal_raw);
      if (wgal_u) {
        let wgal_g = await mc.diffGeom(await mc.clipGeom(wgal_u, hab3867_00), gal_full);
        if (wgal_g && (await approxKm2(wgal_g)) >= 200.0) {
          await mc.resolveAndAppend(out, excluded, "MAG_AH_WEST_GALICIA", [
            { t_start: ts(1795, 10, 24), t_end: ts(1809, 10, 14), geom: wgal_g, name: "West Galicia", endonym: "Westgalizien / Nowa Galicja", adm_level: 1, source: gal_src, allow_large_constituent: true }
          ], proxy, meta);
        }
      }
    }
  }

  // Historical Silesia
  let sil_feats = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_silesia_18c_powiaty.geojson"));
  let sil_gs = [];
  for (let i = 0; i < sil_feats.length; i++) {
    if (sil_feats[i].geometry) {
      let g = await mc.cleanSimpleGeom(sil_feats[i].geometry);
      if (g) sil_gs.push(g);
    }
  }
  let sil_u = await mc.unionGeoms(sil_gs);
  if (sil_u) {
    let sil_aut = hab3867_77 ? await mc.clipGeom(sil_u, hab3867_77) : null;
    let sil_pru = sil_aut ? await mc.diffGeom(sil_u, sil_aut) : sil_u;
    let sil_src = sc.cleanSourceString(meta.sources.ihpan_prussia);
    await mc.resolveAndAppend(out, excluded, "MAG_SIL_DUCHY_1526", [
      { t_start: ts(1526, 8, 29), t_end: ts(1742, 6, 11), geom: sil_u, name: "Duchy of Silesia", endonym: "Herzogtum Schlesien / Księstwo Śląskie", adm_level: 1, source: sil_src, allow_large_constituent: true }
    ], proxy, meta);
    if (sil_pru && (await approxKm2(sil_pru)) >= 200.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_SIL_PRU_1742", [
        { t_start: ts(1742, 6, 11), t_end: ts(1818), geom: sil_pru, name: "Prussian Silesia", endonym: "Provinz Schlesien", adm_level: 1, source: sil_src, allow_large_constituent: true }
      ], proxy, meta);
    }
    if (sil_aut && (await approxKm2(sil_aut)) >= 200.0) {
      await mc.resolveAndAppend(out, excluded, "MAG_SIL_AUT_1742", [
        { t_start: ts(1742, 6, 11), t_end: ts(1815), geom: sil_aut, name: "Austrian Silesia", endonym: "Herzogtum Ober- und Niederschlesien", adm_level: 1, source: sil_src, state_id_override: 3867, allow_large_constituent: true }
      ], proxy, meta);
    }
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      sil_feats, "MAG_PL_SIL_POW", ts(1526, 8, 29), ts(1815), 2, "ihpan_prussia",
      (arg0_ft) => {
        let p = mc.cleanName((arg0_ft.properties && arg0_ft.properties.powiat) || "");
        let tit_p = p.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
        return [`${tit_p} District (Silesia)`, `Powiat ${p}`];
      },
      null, null, null, null, null, true
    );
  }

  let gal_cmap = meta.galicia_circles_clean;
  let gal_cir_fs = mc.loadGeojsonFeatures(mc.findGeojson("ah_galicia_1857_circles.geojson"));
  for (let i = 0; i < gal_cir_fs.length; i++) {
    let ft = gal_cir_fs[i];
    let raw = mc.cleanName((ft.properties && ft.properties.N1857) || "");
    if (!gal_cmap[raw]) continue;
    let info = gal_cmap[raw];
    let ug = await mc.cleanSimpleGeom(ft.geometry);
    if (!ug) continue;
    if (raw === "Krakau") {
      let iv = { t_start: ts(1795, 10, 24), t_end: ts(1809, 10, 14), geom: ug, name: info.name, endonym: info.endonym, adm_level: 2, source: gal_src };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_AH_GAL_CIR", raw), [iv], proxy, meta);
    } else {
      let g77 = hab3867_77 ? await mc.clipGeom(ug, hab3867_77) : ug;
      let ivs_c = [];
      if (g77 && (await approxKm2(g77)) >= 50.0) {
        ivs_c.push({ t_start: ts(1772, 8, 5), t_end: ts(1795, 10, 24), geom: g77, name: info.name, endonym: info.endonym, adm_level: 2, source: gal_src });
      }
      ivs_c.push({ t_start: ts(1795, 10, 24), t_end: ts(1815), geom: ug, name: info.name, endonym: info.endonym, adm_level: 2, source: gal_src });
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_AH_GAL_CIR", raw), ivs_c, proxy, meta);
    }
  }

  // Congress Poland 1867 Powiaty & PRL 1950 Powiaty
  let woj_en_map = tables.woj_en_map || {};
  let gub_pl_map = { Lublin: "lubelska", Siedlce: "siedlecka" };
  let plPowNm = (arg0_ft, arg1_p, arg2_parent_fld, arg3_dup_stems) => {
    let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties[arg1_p]) || "");
    if (!raw || raw === "?") return null;
    let stem = raw.replace(/^powiat\s+/i, "").trim();
    if (!stem || stem === "?") return null;
    if (stem.toLowerCase().startsWith("m.")) {
      let city = stem.replace(/^m\.(\s*st\.?)?\s*/i, "").trim();
      let tit_c = city.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      return [`City of ${tit_c}`, `Miasto ${tit_c}`];
    }
    let tit_s = stem.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    let par = mc.cleanName((arg0_ft.properties && arg0_ft.properties[arg2_parent_fld]) || "");
    if (arg3_dup_stems.has(stem.toLowerCase()) && par) {
      if (arg2_parent_fld === "_1950_woj") {
        let p_en = woj_en_map[par.toLowerCase()] || par.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
        return [`${tit_s} County (${p_en})`, `Powiat ${stem.toLowerCase()} (woj. ${par.toLowerCase()})`];
      }
      let p_pl = gub_pl_map[par] || par;
      return [`${tit_s} County (${par} Governorate)`, `Powiat ${stem.toLowerCase()} (gub. ${p_pl})`];
    }
    return [`${tit_s} County`, `Powiat ${stem.toLowerCase()}`];
  };

  let pow_specs = [
    ["ihpan_congress_poland_1867_powiaty.geojson", "powiat", "gubernia", 1867, 1915, "PL_POW67", "ihpan_partitions"],
    ["ihpan_prl_1950_powiaty.geojson", "_1950_pow", "_1950_woj", 1950, 1975, "PL_POW50", "ihpan_prl"]
  ];
  for (let i = 0; i < pow_specs.length; i++) {
    let [fn, prop, parent_fld, y0, y1, tag, src_k] = pow_specs[i];
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    if (feats.length > 0 && feats[0].properties[prop] === undefined) {
      prop = Object.keys(feats[0].properties || {}).find((arg0_k) => {
        let kl = arg0_k.toLowerCase();
        return kl.indexOf("pow") !== -1 || kl.indexOf("name") !== -1 || kl.indexOf("naz") !== -1;
      }) || prop;
    }
    let p_use = prop;
    let stem_parents = new Map();
    for (let x = 0; x < feats.length; x++) {
      let r0 = mc.cleanName((feats[x].properties && feats[x].properties[p_use]) || "");
      let st0 = r0.replace(/^powiat\s+/i, "").trim().toLowerCase();
      let par0 = mc.cleanName((feats[x].properties && feats[x].properties[parent_fld]) || "");
      if (st0 && par0) {
        if (!stem_parents.has(st0)) stem_parents.set(st0, new Set());
        stem_parents.get(st0).add(par0.toLowerCase());
      }
    }
    let dup_stems = new Set();
    for (let [k, v] of stem_parents.entries()) {
      if (v.size > 1) dup_stems.add(k);
    }
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_${tag}`, ts(y0), ts(y1), 2, src_k,
      (arg0_ft) => plPowNm(arg0_ft, p_use, parent_fld, dup_stems),
      null, null, null, null, null, true
    );
  }
}

module.exports = {
  extractCentralEuropeAndPoland: extractCentralEuropeAndPoland
};
