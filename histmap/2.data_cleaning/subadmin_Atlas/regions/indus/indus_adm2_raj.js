//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let ip = require(path.join(__dirname, "indus_pool.js"));
let iu = require(path.join(__dirname, "indus_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

//Initialise functions
{
  /**
   * Emits Raj ADM2 Districts (1768-1947) and Post-1947 India, Pakistan, Bangladesh, Sri Lanka & Nepal ADM2 Districts.
   * @alias indus_adm2_raj.addRajAndPost47Adm2
   *
   * @param {Object} arg0_ctx
   */
  let addRajAndPost47Adm2 = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let addEntity = ctx.addEntity;
    let bgd2_endo = ctx.bgd2_endo;
    let brit_mask = ctx.brit_mask;
    let dist_pool = ctx.dist_pool;
    let geoms = ctx.geoms;
    let ind2_endo = ctx.ind2_endo;
    let lka2_endo = ctx.lka2_endo;
    let npl2_endo = ctx.npl2_endo;
    let npl_rana_endo = ctx.npl_rana_endo;
    let ohm_by_id = ctx.ohm_by_id;
    let ohmIv = ctx.ohmIv;
    let pak_dist_endo = ctx.pak_dist_endo;
    let pak_div_endo = ctx.pak_div_endo;
    let src_tbl = ctx.src_tbl;
    let tbls = ip.getIndusTables();

    // 10a. Early British Madras Districts (1768-1872)
    let ts_1872 = uf_time.dateToTs(1872, 1, 1);
    for (let i = 0; i < tbls.madras_adm2.length; i++) {
      let [slug, segs] = tbls.madras_adm2[i];
      let ivs = [];
      for (let x = 0; x < segs.length; x++) {
        let [oid, ov_sid, e_ov] = segs[x];
        let nm = ohm_by_id[oid].properties.name;
        let s_ov = (slug === "malabar_south" && ov_sid === 6477) ? "1858-08-02" : null;
        let iv = await ohmIv(ctx, oid, nm, nm, 2, "ohm", ov_sid, e_ov, s_ov);
        if (iv.t_start >= ts_1872) continue;
        if (iv.t_end > ts_1872) iv.t_end = ts_1872;
        ivs.push(iv);
      }
      if (ivs.length > 0) addEntity(`INDUS::adm2::raj_${slug}`, 2, iu.splitByRegimes(ivs, iu.RAJ_REGIMES));
    }

    // 10a2. Full British India ADM2 Districts (1872-1947)
    let isded_src = `${src_tbl.isded_british_india}; ${src_tbl.british_india_hgis}`;
    let ind51_by_st_dk = {};
    let list_1951 = geoms.ind_dist_by_decade["1951"] || geoms.ind_dist_by_decade[1951] || [];
    for (let i = 0; i < list_1951.length; i++) {
      let u = list_1951[i];
      let st0 = iu.cleanIndiaStateName(u.components[0].state);
      let d0 = iu.cleanIndiaDistrictName(u.district);
      ind51_by_st_dk[`${iu.normKey(st0)}|${iu.normKey(d0)}`] = u;
    }

    let dissolve_into_51 = {};
    for (let [k_str, val] of Object.entries(tbls.DISSOLVE_INTO_51 || {})) {
      let m = k_str.match(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/);
      if (m) dissolve_into_51[`${m[1]}|${m[2]}`] = `${val[0]}|${val[1]}`;
    }

    let skip_brit_51 = new Set([
      "puducherry|puducherry", "haryana|mohindergarh",
      "meghalaya|unitedkhasiandjaintiahills", "nagaland|tuensang",
      "arunachalpradesh|aborhills", "arunachalpradesh|baliparafrontiertract",
      "arunachalpradesh|mishmihills", "arunachalpradesh|tirapfrontiertract",
      "odisha|koraput", "odisha|malkangiri", "odisha|nabarangapur", "odisha|rayagada"
    ]);

    let brit_51_buckets = {};
    for (let [key_pair, u] of Object.entries(ind51_by_st_dk)) {
      if (skip_brit_51.has(key_pair)) continue;
      let target = dissolve_into_51[key_pair] || key_pair;
      let g = u.geometry;
      if (brit_mask && (await GeosFramework.intersects(g, brit_mask))) {
        let inter = await GeosFramework.intersection(g, brit_mask);
        let r = inter ? (await GeosFramework.area(inter))/Math.max(1e-9, await GeosFramework.area(g)) : 0.0;
        if (r >= 0.25 || target !== key_pair) {
          if (!brit_51_buckets[target]) brit_51_buckets[target] = [];
          brit_51_buckets[target].push([u, r]);
        }
      }
    }

    let bgd_reg = geoms.bgd_regions;
    if (brit_51_buckets["westbengal|nadia"] && bgd_reg.Kushtia) {
      brit_51_buckets["westbengal|nadia"].push([{ components: [{ state: "West Bengal" }], district: "Nadia", geometry: bgd_reg.Kushtia, is_island: false }, 1.0]);
    }
    if (brit_51_buckets["westbengal|westdinajpur"] && bgd_reg.Dinajpur) {
      brit_51_buckets["westbengal|westdinajpur"].push([{ components: [{ state: "West Bengal" }], district: "Dinajpur", geometry: bgd_reg.Dinajpur, is_island: false }, 1.0]);
    }

    let colonial_renames = tbls.COLONIAL_RENAMES || {};
    let split_starts = tbls.SPLIT_STARTS || {};
    let ts_1885 = uf_time.dateToTs(1885, 1, 1);
    let ts_1899 = uf_time.dateToTs(1899, 1, 1);

    for (let target_k of Object.keys(brit_51_buckets).sort()) {
      let [sk51, dk51] = target_k.split("|");
      let items = brit_51_buckets[target_k];
      let gs = items.map(function (it) { return it[0].geometry; });
      let g = (gs.length === 1) ? gs[0] : await lib.uGeoms(gs);
      if (!g) continue;
      let min_r = Math.min(...items.map(function (it) { return it[1]; }));
      if (min_r < 0.85 && brit_mask) {
        g = await lib.clipGeom(g, brit_mask);
        if (!g || (await GeosFramework.area(g)) < 0.02) continue;
      }
      g = await ip.simplifyRepair(g, 0.0008);
      let parent_rec = items.find(function (it) {
        return iu.normKey(iu.cleanIndiaDistrictName(it[0].district)) === dk51;
      });
      let parent_it = parent_rec ? parent_rec[0] : items[0][0];
      let raw_d = iu.cleanIndiaDistrictName(parent_it.district);
      if (dk51 === "sataranorth") raw_d = "Satara";
      let hist_nm = colonial_renames[dk51] || raw_d;
      let y_start = split_starts[iu.normKey(hist_nm)] || 1872;
      let t_min = uf_time.dateToTs(y_start, 1, 1);
      let regs = iu.britishProvinceRegimes(sk51, dk51);
      let ivs = [];
      let is_isl = items.some(function (it) { return Boolean(it[0].is_island); });

      for (let i = 0; i < regs.length; i++) {
        let [y0, m0, d0, y1, m1, d1, p_nm] = regs[i];
        let s0 = Math.max(t_min, uf_time.dateToTs(y0, m0, d0));
        let s1 = uf_time.dateToTs(y1, m1, d1);
        if (s1 <= s0) continue;
        let hk = iu.normKey(hist_nm);
        if (hk === "ranchi" && y0 < 1899 && s0 < ts_1899) {
          let s_mid = Math.min(s1, ts_1899);
          ivs.push({
            adm_level: 2, endonym: `Lohardaga District (${p_nm})`, geom: g, is_island: is_isl,
            name: `Lohardaga District (${p_nm})`, source: isded_src, state_id_override: 6477,
            t_end: s_mid, t_start: s0
          });
          s0 = s_mid;
        }
        if (hk === "bijapur" && y0 < 1885 && s0 < ts_1885) {
          let s_mid = Math.min(s1, ts_1885);
          ivs.push({
            adm_level: 2, endonym: `Kaladgi District (${p_nm})`, geom: g, is_island: is_isl,
            name: `Kaladgi District (${p_nm})`, source: isded_src, state_id_override: 6477,
            t_end: s_mid, t_start: s0
          });
          s0 = s_mid;
        }
        if (s1 > s0) {
          let d_full = (hist_nm.endsWith("Islands") || hist_nm.includes("Merwara")) ? hist_nm : `${hist_nm} District`;
          ivs.push({
            adm_level: 2, endonym: `${d_full} (${p_nm})`, geom: g, is_island: is_isl,
            name: `${d_full} (${p_nm})`, source: isded_src, state_id_override: 6477,
            t_end: s1, t_start: s0
          });
        }
      }
      if (ivs.length > 0) addEntity(`INDUS::adm2::raj_ind_${sk51}_${iu.normKey(hist_nm)}`, 2, ivs, is_isl, is_isl);
    }

    if (brit_51_buckets["andhrapradesh|eastgodavari"] && brit_51_buckets["andhrapradesh|westgodavari"]) {
      let g_raw = await lib.uGeoms(
        brit_51_buckets["andhrapradesh|eastgodavari"].concat(brit_51_buckets["andhrapradesh|westgodavari"]).map(function (it) { return it[0].geometry; })
      );
      let g_god = (g_raw && brit_mask) ? await lib.clipGeom(g_raw, brit_mask) : g_raw;
      if (g_god) {
        g_god = await ip.simplifyRepair(g_god, 0.0008);
        addEntity("INDUS::adm2::raj_ind_godavari_undiv", 2, [{
          adm_level: 2, endonym: "Godavari District (Madras Presidency)", geom: g_god,
          name: "Godavari District (Madras Presidency)", source: isded_src, state_id_override: 6477,
          t_end: uf_time.dateToTs(1925, 4, 15), t_start: uf_time.dateToTs(1872, 1, 1)
        }]);
      }
    }

    if (brit_51_buckets["maharashtra|eastkhandesh"] && brit_51_buckets["maharashtra|westkhandesh"]) {
      let g_raw = await lib.uGeoms(
        brit_51_buckets["maharashtra|eastkhandesh"].concat(brit_51_buckets["maharashtra|westkhandesh"]).map(function (it) { return it[0].geometry; })
      );
      let g_kh = (g_raw && brit_mask) ? await lib.clipGeom(g_raw, brit_mask) : g_raw;
      if (g_kh) {
        g_kh = await ip.simplifyRepair(g_kh, 0.0008);
        addEntity("INDUS::adm2::raj_ind_khandesh_undiv", 2, [{
          adm_level: 2, endonym: "Khandesh District (Bombay Presidency)", geom: g_kh,
          name: "Khandesh District (Bombay Presidency)", source: isded_src, state_id_override: 6477,
          t_end: uf_time.dateToTs(1906, 1, 1), t_start: uf_time.dateToTs(1872, 1, 1)
        }]);
      }
    }

    // East Bengal & Assam
    for (let i = 0; i < tbls.BGD_BRIT_SPEC.length; i++) {
      let [hist_nm, parts, y0_d, p_grp] = tbls.BGD_BRIT_SPEC[i];
      let gs = parts.map(function (p) { return bgd_reg[p]; }).filter(Boolean);
      if (gs.length === 0) continue;
      let g = await ip.simplifyRepair(await lib.uGeoms(gs), 0.0008);
      let regs = [];
      if (p_grp === "eb") {
        regs = [
          [1872, 1, 1, 1905, 10, 16, "Bengal Presidency"],
          [1905, 10, 16, 1912, 3, 22, "Eastern Bengal and Assam"],
          [1912, 3, 22, 1947, 8, 14, "Bengal Presidency"]
        ];
      } else if (p_grp === "wb") {
        regs = [[1872, 1, 1, 1947, 8, 14, "Bengal Presidency"]];
      } else {
        regs = [
          [1872, 1, 1, 1874, 2, 6, "Bengal Presidency"],
          [1874, 2, 6, 1905, 10, 16, "Assam Province"],
          [1905, 10, 16, 1912, 3, 22, "Eastern Bengal and Assam"],
          [1912, 3, 22, 1947, 8, 14, "Assam Province"]
        ];
      }
      let t_min = uf_time.dateToTs(y0_d, 6, (y0_d === 1882) ? 1 : 1);
      let ivs = [];
      for (let x = 0; x < regs.length; x++) {
        let [a0, b0, c0, a1, b1, c1, p_nm] = regs[x];
        let s0 = Math.max(t_min, uf_time.dateToTs(a0, b0, c0));
        let s1 = uf_time.dateToTs(a1, b1, c1);
        if (s1 > s0) {
          ivs.push({
            adm_level: 2, endonym: `${hist_nm} District (${p_nm})`, geom: g,
            name: `${hist_nm} District (${p_nm})`,
            source: `${src_tbl.british_india_hgis}; ${src_tbl.geoboundaries_bgd}`,
            state_id_override: 6477, t_end: s1, t_start: s0
          });
        }
      }
      if (ivs.length > 0) addEntity(`INDUS::adm2::raj_bgd_${iu.normKey(hist_nm)}`, 2, ivs);
    }

    // West Punjab, NWFP, Sindh & British Baluchistan
    let pak_by_nm = {};
    for (let i = 0; i < geoms.pak_adm2.length; i++) pak_by_nm[geoms.pak_adm2[i].name] = geoms.pak_adm2[i].geometry;
    let post47_prov_map = {
      baluch: "Balochistan",
      nwfp: "North-West Frontier Province",
      punjab: "Punjab (Pakistan)",
      sind: "Sindh"
    };
    let ts_1901 = uf_time.dateToTs(1901, 1, 1);

    for (let i = 0; i < tbls.PAK_BRIT_SPEC.length; i++) {
      let [hist_nm, parts, y0_p, p_grp] = tbls.PAK_BRIT_SPEC[i];
      let gs = parts.map(function (p) { return pak_by_nm[p]; }).filter(Boolean);
      if (gs.length === 0) continue;
      let g_u = await lib.uGeoms(gs);
      let g = (g_u && brit_mask) ? await lib.clipGeom(g_u, brit_mask) : g_u;
      if (!g || (await GeosFramework.area(g)) < 0.02) continue;
      g = await ip.simplifyRepair(g, 0.0008);
      let regs = [];
      if (p_grp === "punjab") {
        regs = [[1872, 1, 1, 1947, 8, 14, "Punjab Province"]];
      } else if (p_grp === "nwfp") {
        regs = [[1872, 1, 1, 1901, 11, 9, "Punjab Province"], [1901, 11, 9, 1947, 8, 14, "North-West Frontier Province"]];
      } else if (p_grp === "sind") {
        regs = [[1872, 1, 1, 1936, 4, 1, "Bombay Presidency"], [1936, 4, 1, 1947, 8, 14, "Sind Province"]];
      } else {
        regs = [[1887, 11, 1, 1947, 8, 14, "British Baluchistan"]];
      }
      let t_min = uf_time.dateToTs(y0_p, (y0_p === 1887) ? 11 : 1, 1);
      let ivs = [];
      for (let x = 0; x < regs.length; x++) {
        let [a0, b0, c0, a1, b1, c1, p_nm] = regs[x];
        let s0 = Math.max(t_min, uf_time.dateToTs(a0, b0, c0));
        let s1 = uf_time.dateToTs(a1, b1, c1);
        if (s1 > s0) {
          if (hist_nm === "Sukkur" && s0 < ts_1901) {
            let s_mid = Math.min(s1, ts_1901);
            ivs.push({
              adm_level: 2, endonym: `Shikarpur District (${p_nm})`, geom: g,
              name: `Shikarpur District (${p_nm})`,
              source: `${src_tbl.british_india_hgis}; ${src_tbl.geoboundaries_pak}`,
              state_id_override: 6477, t_end: s_mid, t_start: s0
            });
            s0 = s_mid;
          }
          if (s1 > s0) {
            ivs.push({
              adm_level: 2, endonym: `${hist_nm} District (${p_nm})`, geom: g,
              name: `${hist_nm} District (${p_nm})`,
              source: `${src_tbl.british_india_hgis}; ${src_tbl.geoboundaries_pak}`,
              state_id_override: 6477, t_end: s1, t_start: s0
            });
          }
        }
      }
      ivs.push({
        adm_level: 2,
        endonym: iu.getPakistanAdm2Endonym(hist_nm, pak_div_endo, pak_dist_endo, false),
        geom: g,
        name: `${hist_nm} District (${post47_prov_map[p_grp]})`,
        source: `${src_tbl.british_india_hgis}; ${src_tbl.geoboundaries_pak}`,
        state_id_override: 7335,
        t_end: uf_time.dateToTs(1955, 10, 14),
        t_start: uf_time.dateToTs(1947, 8, 14)
      });
      if (ivs.length > 0) {
        addEntity(`INDUS::adm2::raj_pak_${iu.normKey(hist_nm)}`, 2, ivs, false, (p_grp === "sind" || p_grp === "baluch"));
      }
    }

    // 10b. India ADM2 Districts (1951-2026)
    let single_ut_skip = new Set(["chandigarh", "dadraandnagarhaveli", "dadaranagarhavelli", "lakshadweep", "laccadiveminicoyandamindiviislands", "delhi", "puducherry", "pondicherry", "damananddiu"]);
    let ladakh_dists = new Set(["Kargil", "Leh (ladakh)", "Leh (Ladakh)", "Leh"]);
    let harvard_merges = {
      "chandigarh|ambala": "haryana|ambala",
      "haryana|sangrur": "punjab|sangrur",
      "tamilnadu|trivandrum": "kerala|trivandrum",
      "uttarakhand|saharanpur": "uttarpradesh|saharanpur"
    };
    let colliding_regimes = {
      "bihar|aurangabad": [[null, null, "Bihar"]],
      "bihar|bhojpur": [[null, null, "Bihar"]],
      "chhattisgarh|bijapur": [[null, null, "Chhattisgarh"]],
      "chhattisgarh|bilaspur": [[null, uf_time.dateToTs(2000, 11, 1), "Madhya Pradesh"], [uf_time.dateToTs(2000, 11, 1), null, "Chhattisgarh"]],
      "chhattisgarh|raigarh": [[null, uf_time.dateToTs(2000, 11, 1), "Madhya Pradesh"], [uf_time.dateToTs(2000, 11, 1), null, "Chhattisgarh"]],
      "himachalpradesh|bilaspur": [[null, uf_time.dateToTs(1954, 7, 1), "Bilaspur State"], [uf_time.dateToTs(1954, 7, 1), null, "Himachal Pradesh"]],
      "himachalpradesh|hamirpur": [[null, null, "Himachal Pradesh"]],
      "karnataka|bijapur": [[null, uf_time.dateToTs(1956, 11, 1), "Bombay"], [uf_time.dateToTs(1956, 11, 1), uf_time.dateToTs(1973, 11, 1), "Mysore"], [uf_time.dateToTs(1973, 11, 1), null, "Karnataka"]],
      "maharashtra|aurangabad": [[null, uf_time.dateToTs(1956, 11, 1), "Hyderabad"], [uf_time.dateToTs(1956, 11, 1), uf_time.dateToTs(1960, 5, 1), "Bombay"], [uf_time.dateToTs(1960, 5, 1), null, "Maharashtra"]],
      "maharashtra|raigarh": [[null, null, "Maharashtra"]],
      "rajasthan|pratapgarh": [[null, null, "Rajasthan"]],
      "uttarpradesh|hamirpur": [[null, null, "Uttar Pradesh"]],
      "uttarpradesh|lalitpur": [[null, null, "Uttar Pradesh"]],
      "uttarpradesh|pratapgarh": [[null, null, "Uttar Pradesh"]]
    };

    let ind_adm2_grouped = {};
    let appendIndiaAdm2 = function (arg0_sk, arg1_dk, arg2_t0, arg3_t1, arg4_geom, arg5_draw, arg6_endo, arg7_src, arg8_isl, arg9_sid) {
      let key = `${arg0_sk}|${arg1_dk}`;
      if (!ind_adm2_grouped[key]) ind_adm2_grouped[key] = [];
      let regimes = colliding_regimes[key];
      let sid_ov = (arg9_sid === undefined) ? 7365 : arg9_sid;
      if (!regimes) {
        let rec_iv = {
          adm_level: 2, endonym: arg6_endo, geom: arg4_geom, is_island: arg8_isl,
          name: `${arg5_draw} District`, source: arg7_src, t_end: arg3_t1, t_start: arg2_t0
        };
        if (sid_ov !== null) rec_iv.state_id_override = sid_ov;
        ind_adm2_grouped[key].push(rec_iv);
        return;
      }
      for (let i = 0; i < regimes.length; i++) {
        let [r0, r1, st_label] = regimes[i];
        let s0 = (r0 !== null) ? Math.max(arg2_t0, r0) : arg2_t0;
        let s1 = (r1 !== null) ? Math.min(arg3_t1, r1) : arg3_t1;
        if (s0 < s1) {
          let rec_iv = {
            adm_level: 2, endonym: arg6_endo, geom: arg4_geom, is_island: arg8_isl,
            name: `${arg5_draw} District (${st_label})`, source: arg7_src, t_end: s1, t_start: s0
          };
          if (sid_ov !== null) rec_iv.state_id_override = sid_ov;
          ind_adm2_grouped[key].push(rec_iv);
        }
      }
    };

    let dec_src = `${src_tbl.datameet_india}; ${src_tbl.harvard_india_lineage}`;
    let dec_spans = [
      [1951, [1947, 8, 15], [1950, 1, 26], dec_src, null],
      [1951, [1950, 1, 26], [1961, 3, 1], dec_src, 7365],
      [1961, [1961, 3, 1], [1971, 4, 1], dec_src, 7365],
      [1971, [1971, 4, 1], [1981, 3, 1], dec_src, 7365],
      [1981, [1981, 3, 1], [1991, 3, 1], dec_src, 7365],
      [1991, [1991, 3, 1], [2001, 3, 1], dec_src, 7365]
    ];
    for (let i = 0; i < dec_spans.length; i++) {
      let [dec, s_ymd, e_ymd, src_s, sid_ov] = dec_spans[i];
      let dec_buckets = {};
      let dec_rows = geoms.ind_dist_by_decade[String(dec)] || geoms.ind_dist_by_decade[dec] || [];
      for (let x = 0; x < dec_rows.length; x++) {
        let u = dec_rows[x];
        let c0 = u.components[0];
        let st_raw = iu.cleanIndiaStateName(c0.state);
        let d_raw = iu.cleanIndiaDistrictName(u.district);
        let sk = iu.normKey(st_raw);
        let dk = iu.normKey(d_raw);
        if (single_ut_skip.has(dk) || sk === "sikkim" || (sk === "jammuandkashmir" && dec === 1951) || (sk === "goa" && dec === 1951)) {
          continue;
        }
        let orig_key = `${sk}|${dk}`;
        let m_key = harvard_merges[orig_key] || orig_key;
        if (!dec_buckets[m_key]) {
          let [m_sk, m_dk] = m_key.split("|");
          dec_buckets[m_key] = {
            d_raw: d_raw, dk: m_dk, geoms: [u.geometry], is_island: Boolean(u.is_island),
            sk: m_sk, st_raw: (orig_key === m_key) ? st_raw : null
          };
        } else {
          dec_buckets[m_key].geoms.push(u.geometry);
          if (orig_key === m_key) dec_buckets[m_key].st_raw = st_raw;
          dec_buckets[m_key].is_island = dec_buckets[m_key].is_island || Boolean(u.is_island);
        }
      }
      for (let b of Object.values(dec_buckets)) {
        let st_use = b.st_raw || iu.cleanIndiaStateName(b.sk);
        if (st_use === "uttarpradesh") st_use = "Uttar Pradesh";
        else if (st_use === "haryana") st_use = "Haryana";
        else if (st_use === "punjab") st_use = "Punjab";
        else if (st_use === "kerala") st_use = "Kerala";
        let g_use = (b.geoms.length === 1) ? b.geoms[0] : await lib.uGeoms(b.geoms);
        let t0 = (b.sk === "goa" && dec === 1961) ? uf_time.dateToTs(1961, 12, 19) : uf_time.dateToTs(s_ymd[0], s_ymd[1], s_ymd[2]);
        let t1 = uf_time.dateToTs(e_ymd[0], e_ymd[1], e_ymd[2]);
        let endo = iu.getIndiaAdm2Endonym(b.d_raw, st_use, ind2_endo);
        appendIndiaAdm2(b.sk, b.dk, t0, t1, g_use, b.d_raw, endo, src_s, b.is_island, sid_ov);
      }
    }

    for (let i = 0; i < geoms.ind2001.length; i++) {
      let u = geoms.ind2001[i];
      let st_raw = iu.cleanIndiaStateName(u.state);
      let d_raw = iu.cleanIndiaDistrictName(u.district);
      let sk = iu.normKey(st_raw);
      let dk = iu.normKey(d_raw);
      if (single_ut_skip.has(dk)) continue;
      let endo = iu.getIndiaAdm2Endonym(d_raw, st_raw, ind2_endo);
      appendIndiaAdm2(sk, dk, uf_time.dateToTs(2001, 3, 1), uf_time.dateToTs(2011, 3, 1), u.geometry, d_raw, endo, src_tbl.datameet_india, Boolean(u.is_island));
    }

    for (let i = 0; i < geoms.ind2011.length; i++) {
      let u = geoms.ind2011[i];
      let st_raw = iu.cleanIndiaStateName(u.state);
      let d_raw = iu.cleanIndiaDistrictName(u.district);
      let sk = iu.normKey(st_raw);
      let dk = iu.normKey(d_raw);
      if (single_ut_skip.has(dk)) continue;
      let endo = iu.getIndiaAdm2Endonym(d_raw, st_raw, ind2_endo);
      if (st_raw === "Jammu and Kashmir" && ladakh_dists.has(u.district)) {
        appendIndiaAdm2(sk, dk, uf_time.dateToTs(2011, 3, 1), uf_time.dateToTs(2019, 10, 31), u.geometry, d_raw, endo, src_tbl.datameet_india, Boolean(u.is_island));
        let endo_ld = iu.getIndiaAdm2Endonym(d_raw, "Ladakh", ind2_endo);
        appendIndiaAdm2(sk, dk, uf_time.dateToTs(2019, 10, 31), uf_time.dateToTs(2026, 1, 2), u.geometry, d_raw, endo_ld, src_tbl.datameet_india, Boolean(u.is_island));
      } else {
        appendIndiaAdm2(sk, dk, uf_time.dateToTs(2011, 3, 1), uf_time.dateToTs(2026, 1, 2), u.geometry, d_raw, endo, src_tbl.datameet_india, Boolean(u.is_island));
      }
    }

    for (let i = 0; i < tbls.JK_1951_GROUPS.length; i++) {
      let [jk_nm, jk_parts] = tbls.JK_1951_GROUPS[i];
      let gs_jk = jk_parts.map(function (p) { return dist_pool[iu.normKey(p)]; }).filter(Boolean);
      if (gs_jk.length > 0) {
        let g_jk = await ip.simplifyRepair(await lib.uGeoms(gs_jk), 0.0008);
        let endo_jk = iu.getIndiaAdm2Endonym(jk_nm, "Jammu and Kashmir", ind2_endo);
        let t47 = uf_time.dateToTs(1947, 10, 27);
        let t50 = uf_time.dateToTs(1950, 1, 26);
        let t61 = uf_time.dateToTs(1961, 3, 1);
        let src_jk = `${src_tbl.datameet_india}; ${src_tbl.harvard_india_lineage}`;
        appendIndiaAdm2("jammuandkashmir", iu.normKey(jk_nm), t47, t50, g_jk, jk_nm, endo_jk, src_jk, false, null);
        appendIndiaAdm2("jammuandkashmir", iu.normKey(jk_nm), t50, t61, g_jk, jk_nm, endo_jk, src_jk, false, 7365);
      }
    }

    for (let key_pair of Object.keys(ind_adm2_grouped).sort()) {
      let [sk, dk] = key_pair.split("|");
      let ivs = ind_adm2_grouped[key_pair];
      let is_isl = ivs.some(function (iv) { return Boolean(iv.is_island); });
      addEntity(`INDUS::adm2::in_${sk}_${dk}`, 2, ivs, is_isl, is_isl);
    }

    // 10c. Pakistan ADM2
    let pak_by_nm2 = {};
    for (let i = 0; i < geoms.pak_adm2.length; i++) {
      pak_by_nm2[iu.cleanPakistanName(geoms.pak_adm2[i].name)] = geoms.pak_adm2[i].geometry;
    }
    let t_rep_pak = uf_time.dateToTs(1956, 3, 23);
    let pak_remote_set = new Set(["Kalat", "Kharan", "Makran", "Las Bela", "Gilgit", "Baltistan"]);

    for (let i = 0; i < tbls.PAK_POST47_STATES.length; i++) {
      let [st_p, parts_p, y0_p, y1_p] = tbls.PAK_POST47_STATES[i];
      let gs_p = parts_p.map(function (p) { return pak_by_nm2[p]; }).filter(Boolean);
      if (gs_p.length === 0) continue;
      let gp_u = await ip.simplifyRepair(await lib.uGeoms(gs_p), 0.0008);
      let t0_p = uf_time.dateToTs(y0_p, (y0_p === 1947) ? 8 : 1, (y0_p === 1947) ? 14 : 1);
      let t1_p = uf_time.dateToTs(y1_p, (y1_p === 1955) ? 10 : 3, (y1_p === 1955) ? 14 : 1);
      let ivs_p = [];
      let endo_p = iu.getPakistanAdm2Endonym(st_p, pak_div_endo, pak_dist_endo, false);
      if (t0_p < t_rep_pak) {
        ivs_p.push({ adm_level: 2, endonym: endo_p, geom: gp_u, name: `${st_p} District (Pakistan)`, source: src_tbl.geoboundaries_pak, state_id_override: 7335, t_end: Math.min(t1_p, t_rep_pak), t_start: t0_p });
      }
      if (t1_p > t_rep_pak) {
        ivs_p.push({ adm_level: 2, endonym: endo_p, geom: gp_u, name: `${st_p} District (Pakistan)`, source: src_tbl.geoboundaries_pak, state_id_override: 7399, t_end: t1_p, t_start: Math.max(t0_p, t_rep_pak) });
      }
      if (ivs_p.length > 0) addEntity(`INDUS::adm2::pak_hist_${iu.normKey(st_p)}`, 2, ivs_p, false, pak_remote_set.has(st_p));
    }

    for (let [div_nm, g] of Object.entries(geoms.pak_one_unit_divs)) {
      let div_clean = iu.cleanPakistanName(div_nm);
      let endo_div = iu.getPakistanAdm2Endonym(div_clean, pak_div_endo, pak_dist_endo, true);
      addEntity(`INDUS::adm2::pak_ou_${iu.normKey(div_clean)}`, 2, [
        { adm_level: 2, endonym: endo_div, geom: g, name: `${div_clean} Division (West Pakistan)`, source: src_tbl.geoboundaries_pak, state_id_override: 7335, t_end: uf_time.dateToTs(1956, 3, 23), t_start: uf_time.dateToTs(1955, 10, 14) },
        { adm_level: 2, endonym: endo_div, geom: g, name: `${div_clean} Division (West Pakistan)`, source: src_tbl.geoboundaries_pak, state_id_override: 7399, t_end: uf_time.dateToTs(1970, 7, 1), t_start: uf_time.dateToTs(1956, 3, 23) }
      ]);
    }
    for (let [div_nm, g] of Object.entries(geoms.pak_divs)) {
      let div_clean = iu.cleanPakistanName(div_nm);
      addEntity(`INDUS::adm2::pak_div_${iu.normKey(div_clean)}`, 2, [{
        adm_level: 2, endonym: iu.getPakistanAdm2Endonym(div_clean, pak_div_endo, pak_dist_endo, true),
        geom: g, name: `${div_clean} Division (Pakistan)`, source: src_tbl.geoboundaries_pak,
        state_id_override: 7399, t_end: uf_time.dateToTs(1998, 3, 1), t_start: uf_time.dateToTs(1970, 7, 1)
      }]);
    }
    for (let i = 0; i < geoms.pak_adm2.length; i++) {
      let u = geoms.pak_adm2[i];
      let nm = iu.cleanPakistanName(u.name);
      if (["azadkashmir", "islamabadcapitalterritory"].includes(iu.normKey(nm))) continue;
      addEntity(`INDUS::adm2::pak_${iu.normKey(nm)}`, 2, [{
        adm_level: 2, endonym: iu.getPakistanAdm2Endonym(nm, pak_div_endo, pak_dist_endo, false),
        geom: u.geometry, name: `${nm} District (Pakistan)`, source: src_tbl.geoboundaries_pak,
        state_id_override: 7399, t_end: null, t_start: uf_time.dateToTs(1998, 3, 1)
      }]);
    }

    // 10d. Bangladesh ADM2
    for (let [rname, g] of Object.entries(geoms.bgd_regions)) {
      let endo = bgd2_endo[rname] || `${rname} জেলা`;
      addEntity(`INDUS::adm2::bgd_hist_${iu.normKey(rname)}`, 2, [
        { adm_level: 2, endonym: endo, geom: g, name: `${rname} District (East Bengal)`, source: src_tbl.geoboundaries_bgd, state_id_override: 7335, t_end: uf_time.dateToTs(1956, 3, 23), t_start: uf_time.dateToTs(1947, 8, 14) },
        { adm_level: 2, endonym: endo, geom: g, name: `${rname} District (East Pakistan)`, source: src_tbl.geoboundaries_bgd, state_id_override: 7399, t_end: uf_time.dateToTs(1971, 12, 16), t_start: uf_time.dateToTs(1956, 3, 23) },
        { adm_level: 2, endonym: endo, geom: g, name: `${rname} District (Bangladesh)`, source: src_tbl.geoboundaries_bgd, state_id_override: 7522, t_end: uf_time.dateToTs(1984, 2, 1), t_start: uf_time.dateToTs(1971, 12, 16) }
      ]);
    }
    for (let i = 0; i < geoms.bgd_adm2.length; i++) {
      let u = geoms.bgd_adm2[i];
      let nm = u.name;
      addEntity(`INDUS::adm2::bgd_${iu.normKey(nm)}`, 2, [{
        adm_level: 2, endonym: bgd2_endo[nm] || `${nm} জেলা`, geom: u.geometry,
        name: `${nm} Zila (Bangladesh)`, source: src_tbl.geoboundaries_bgd,
        state_id_override: 7522, t_end: null, t_start: uf_time.dateToTs(1984, 2, 1)
      }]);
    }

    // 10e. Sri Lanka ADM2
    let lka_by_nm = {};
    for (let i = 0; i < geoms.lka_adm2.length; i++) lka_by_nm[geoms.lka_adm2[i].name] = geoms.lka_adm2[i].geometry;
    let lka_dist_splits = tbls.LKA_DIST_SPLITS || {};
    let lka_parents = tbls.LKA_PARENTS || {};
    for (let i = 0; i < geoms.lka_adm2.length; i++) {
      let u = geoms.lka_adm2[i];
      let nm = u.name;
      let endo = lka2_endo[nm];
      let ivs_lka = [];
      if (lka_dist_splits[nm]) {
        let s_ymd = lka_dist_splits[nm][0];
        ivs_lka.push({
          adm_level: 2, endonym: endo, geom: u.geometry, is_island: true, name: nm,
          source: src_tbl.geoboundaries_lka, t_end: uf_time.dateToTs(2026, 1, 2),
          t_start: uf_time.dateToTs(s_ymd[0], s_ymd[1], s_ymd[2])
        });
      } else if (lka_parents[nm]) {
        for (let x = 0; x < lka_parents[nm].length; x++) {
          let [a_ymd, b_ymd, part_nms] = lka_parents[nm][x];
          let gs = part_nms.map(function (p) { return lka_by_nm[p]; }).filter(Boolean);
          let g_l = (gs.length === 1) ? u.geometry : await lib.uGeoms(gs);
          ivs_lka.push({
            adm_level: 2, endonym: endo, geom: g_l, is_island: true, name: nm,
            source: src_tbl.geoboundaries_lka,
            t_end: uf_time.dateToTs(b_ymd[0], b_ymd[1], b_ymd[2]),
            t_start: uf_time.dateToTs(a_ymd[0], a_ymd[1], a_ymd[2])
          });
        }
      } else {
        ivs_lka.push({
          adm_level: 2, endonym: endo, geom: u.geometry, is_island: true, name: nm,
          source: src_tbl.geoboundaries_lka, t_end: uf_time.dateToTs(2026, 1, 2),
          t_start: uf_time.dateToTs(1872, 1, 1)
        });
      }
      addEntity(`INDUS::adm2::lka_${iu.normKey(nm)}`, 2, iu.splitByRegimes(ivs_lka, iu.LKA_REGIMES), true);
    }

    // 10f. Nepal ADM2
    let npl_by_nm = {};
    for (let i = 0; i < geoms.npl_adm2.length; i++) npl_by_nm[geoms.npl_adm2[i].name] = geoms.npl_adm2[i].geometry;
    for (let i = 0; i < tbls.NPL_RANA_GROUPS.length; i++) {
      let [r_nm, parts, y0_n] = tbls.NPL_RANA_GROUPS[i];
      let gs = parts.map(function (p) { return npl_by_nm[p]; }).filter(Boolean);
      if (gs.length === 0) continue;
      let g = await ip.simplifyRepair(await lib.uGeoms(gs), 0.0008);
      let t0_n = uf_time.dateToTs(1775, 1, 1);
      if (y0_n === 1860) t0_n = uf_time.dateToTs(1860, 11, 1);
      else if (y0_n === 1791) t0_n = uf_time.dateToTs(1791, 1, 1);
      addEntity(`INDUS::adm2::npl_rana_${iu.normKey(r_nm)}`, 2, [{
        adm_level: 2, endonym: npl_rana_endo[r_nm], geom: g, name: r_nm,
        source: `${src_tbl.geoboundaries_npl}; ${src_tbl.british_india_hgis}`,
        state_id_override: 5454, t_end: uf_time.dateToTs(1961, 4, 13), t_start: t0_n
      }]);
    }
    for (let i = 0; i < geoms.npl_adm2.length; i++) {
      let u = geoms.npl_adm2[i];
      let nm = u.name;
      let disp_nm = (nm === "Bhojpur" || nm === "Lalitpur") ? `${nm} District (Nepal)` : `${nm} District`;
      addEntity(`INDUS::adm2::npl_${iu.normKey(nm)}`, 2, [
        { adm_level: 2, endonym: npl2_endo[nm], geom: u.geometry, name: disp_nm, source: src_tbl.geoboundaries_npl, state_id_override: 5454, t_end: uf_time.dateToTs(2008, 5, 28), t_start: uf_time.dateToTs(1961, 4, 13) },
        { adm_level: 2, endonym: npl2_endo[nm], geom: u.geometry, name: disp_nm, source: src_tbl.geoboundaries_npl, state_id_override: 7747, t_end: null, t_start: uf_time.dateToTs(2008, 5, 28) }
      ]);
    }
  };

  let indus_adm2_raj = {
    addRajAndPost47Adm2: addRajAndPost47Adm2
  };

  if (typeof global !== "undefined") global.indus_adm2_raj = indus_adm2_raj;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_adm2_raj;
}
