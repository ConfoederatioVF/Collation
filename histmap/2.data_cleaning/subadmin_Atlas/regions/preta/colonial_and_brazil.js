//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let pl = require(path.resolve(__dirname, "./loaders.js"));
let bra_post = require(path.resolve(__dirname, "./brazil_post_indep.js"));

//Initialise constants
let END_TS = pl.END_TS;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let TABLES = pl.TABLES;

//Exported module
{
  let preta_col_bra = {
    /**
     * Builds the shared emission context (`getOhm`, `defactoUnion`, `emit`, `records`, `excluded`).
     * @alias preta_col_bra.buildContext
     *
     * @param {Object} arg0_data
     * @param {Object} arg1_meta
     * @param {Object} arg2_idx
     * @returns {Object}
     */
    buildContext (arg0_data, arg1_meta, arg2_idx) {
      let data = arg0_data;
      let meta = arg1_meta;
      let idx = arg2_idx;
      let records = [];
      let excluded = [];

      let excl_sids = new Set((meta.excluded_state_ids || []).map(function (s) { return Math.trunc(s); }));
      for (let i = 0; i < (idx.polities || []).length; i++) {
        let pobj = idx.polities[i];
        let ct_l = String(pobj.control_type || "").toLowerCase();
        let nm_l = String(pobj.name || "").toLowerCase();
        if (ct_l.includes("military occupation") || nm_l.includes("military occupation")) {
          excl_sids.add(Math.trunc(pobj.state_id));
        }
      }

      let getOhm = async function (arg0_year, arg1_names, arg2_bbox, arg3_al) {
        let al_set = new Set(arg3_al || ["4"]);
        let t = Number(arg0_year) + 0.45;
        let out = {};
        let feats = data.ohm || [];
        let bbx = arg2_bbox ? GeosFramework.bounds(arg2_bbox) : null;
        for (let i = 0; i < feats.length; i++) {
          let f = feats[i];
          if (!al_set.has(f.al)) continue;
          if (!(f.y0 <= t && t <= f.y1)) continue;
          if (arg1_names && !arg1_names.has(f.name)) continue;
          if (bbx) {
            let cp = await GeosFramework.centroid(f.geom);
            if (!cp || cp[0] < bbx[0] || cp[0] > bbx[2] || cp[1] < bbx[1] || cp[1] > bbx[3]) continue;
          }
          let nm = f.name;
          out[nm] = out[nm] ? (await lib.uGeoms([out[nm], f.geom])) : f.geom;
        }
        return out;
      };

      let preta_clip_env = GeosFramework.makeBox(-82.0, -36.0, -31.0, 13.0);
      let df_preta_geom_cache = {};
      let df_raw_by_sid = {};
      for (let i = 0; i < idx.intervals.length; i++) {
        let d_iv = idx.intervals[i];
        let gidx = Math.trunc(d_iv.geom_idx);
        let raw_g = idx.getGeom(gidx);
        let rb = GeosFramework.bounds(raw_g);
        if (rb[2] < -82.0 || rb[0] > -31.0 || rb[3] < -36.0 || rb[1] > 13.0) continue;
        let sid = Math.trunc(d_iv.state_id);
        if (!df_raw_by_sid[sid]) df_raw_by_sid[sid] = [];
        df_raw_by_sid[sid].push([Math.trunc(d_iv.t_start), Math.trunc(d_iv.t_end), gidx]);
      }

      let df_epochs_cache = {};
      let clip_cutoff_ts = pl.ts(1960, 1, 1);

      let getSidPretaEpochs = async function (arg0_sid) {
        let sid_i = Math.trunc(arg0_sid);
        if (df_epochs_cache[sid_i]) return df_epochs_cache[sid_i];
        let raw_entries = df_raw_by_sid[sid_i] || [];
        if (raw_entries.length === 0) {
          df_epochs_cache[sid_i] = [];
          return [];
        }
        let cuts_set = new Set();
        for (let i = 0; i < raw_entries.length; i++) {
          cuts_set.add(raw_entries[i][0]);
          cuts_set.add(raw_entries[i][1]);
        }
        let cuts = Array.from(cuts_set).sort(function (a, b) { return a - b; });
        let local_u_cache = {};
        let merged = [];
        for (let idx_c = 0; idx_c < cuts.length - 1; idx_c++) {
          let ca = cuts[idx_c];
          let cb = cuts[idx_c + 1];
          if (cb <= ca) continue;
          let mid = Math.floor((ca + cb)/2);
          let gi_set = new Set();
          for (let i = 0; i < raw_entries.length; i++) {
            if (raw_entries[i][0] <= mid && mid < raw_entries[i][1]) gi_set.add(raw_entries[i][2]);
          }
          if (gi_set.size === 0) continue;
          let gidxs_sorted = Array.from(gi_set).sort(function (a, b) { return a - b; });
          let gkey = gidxs_sorted.join(",");
          if (!(gkey in local_u_cache)) {
            let parts = [];
            for (let i = 0; i < gidxs_sorted.length; i++) {
              let gi = gidxs_sorted[i];
              if (!(gi in df_preta_geom_cache)) {
                df_preta_geom_cache[gi] = await lib.clipGeom(idx.getGeom(gi), preta_clip_env);
              }
              if (df_preta_geom_cache[gi]) parts.push(df_preta_geom_cache[gi]);
            }
            let du_raw = parts.length > 0 ? (await lib.uGeoms(parts)) : null;
            if (du_raw && sid_i === 4196) du_raw = await pl.stripSmallInteriors(du_raw, 1000.0);
            local_u_cache[gkey] = du_raw;
          }
          let du = local_u_cache[gkey];
          if (!du) continue;
          if (merged.length > 0 && merged[merged.length - 1][1] === ca && merged[merged.length - 1][3] === gkey) {
            merged[merged.length - 1][1] = cb;
          } else {
            merged.push([ca, cb, du, gkey, GeosFramework.bounds(du)]);
          }
        }
        df_epochs_cache[sid_i] = merged;
        console.log(`[extract_preta] Cached defacto epochs sid=${sid_i}: ${merged.length} merged from ${cuts.length - 1} cuts`);
        return merged;
      };

      let clipToDefactoEpochs = async function (arg0_geom, arg1_sid, arg2_t0, arg3_t1) {
        let epochs = await getSidPretaEpochs(arg1_sid);
        if (!epochs || epochs.length === 0) return [[arg2_t0, arg3_t1, arg0_geom]];
        let gb = GeosFramework.bounds(arg0_geom);
        let rel = [];
        for (let i = 0; i < epochs.length; i++) {
          let ep = epochs[i];
          if (ep[1] > arg2_t0 && ep[0] < arg3_t1) {
            let db = ep[4];
            if (!(db[2] < gb[0] || gb[2] < db[0] || db[3] < gb[1] || gb[3] < db[1])) {
              rel.push([Math.max(arg2_t0, ep[0]), Math.min(arg3_t1, ep[1]), ep[2], db]);
            }
          }
        }
        if (rel.length === 0) return [[arg2_t0, arg3_t1, arg0_geom]];
        let cuts_set = new Set([arg2_t0, arg3_t1]);
        for (let i = 0; i < rel.length; i++) {
          cuts_set.add(rel[i][0]);
          cuts_set.add(rel[i][1]);
        }
        let cuts = Array.from(cuts_set).sort(function (a, b) { return a - b; });
        let spans = [];
        for (let idx_c = 0; idx_c < cuts.length - 1; idx_c++) {
          let ca = cuts[idx_c];
          let cb = cuts[idx_c + 1];
          if (cb <= ca) continue;
          let mid = Math.floor((ca + cb)/2);
          let hit = null;
          for (let i = 0; i < rel.length; i++) {
            if (rel[i][0] <= mid && mid < rel[i][1]) {
              hit = rel[i][2];
              break;
            }
          }
          if (!hit) {
            if (spans.length > 0) {
              spans[spans.length - 1][1] = cb;
              continue;
            }
            hit = rel[0][2];
          }
          let cur_g = await pl.keepSignificantComponents(await lib.clipGeom(arg0_geom, hit), 0.005);
          if (!cur_g) continue;
          if (spans.length > 0 && (await pl.geomEquals(cur_g, spans[spans.length - 1][2]))) {
            spans[spans.length - 1][1] = cb;
          } else {
            spans.push([ca, cb, cur_g]);
          }
        }
        return spans;
      };

      let emit = async function (arg0_uid, arg1_adm, arg2_ivs, arg3_is_isl, arg4_allow_rem, arg5_crk, arg6_extra_excl) {
        let is_isl_default = Boolean(arg3_is_isl);
        let allow_rem = Boolean(arg4_allow_rem);
        let iv_excl = new Set(excl_sids);
        if (arg6_extra_excl) {
          for (let s of arg6_extra_excl) iv_excl.add(Math.trunc(s));
        }
        let resolved_ivs = [];
        let sorted_ivs = arg2_ivs.slice().sort(function (a, b) { return Math.trunc(a.t_start) - Math.trunc(b.t_start); });
        for (let x = 0; x < sorted_ivs.length; x++) {
          let iv = sorted_ivs[x];
          let t0 = Math.trunc(iv.t_start);
          let t1 = (iv.t_end !== null && iv.t_end !== undefined) ? Math.trunc(iv.t_end) : END_TS;
          if (t1 <= t0) continue;
          if (iv.state_id_override !== null && iv.state_id_override !== undefined) {
            resolved_ivs.push(iv);
            continue;
          }
          let g_norm = await sc.repairAndNormaliseGeom(iv.geom);
          if (!g_norm) continue;
          let is_i = (iv.is_island !== undefined) ? Boolean(iv.is_island) : is_isl_default;
          let rem_i = (iv.allow_remote !== undefined) ? Boolean(iv.allow_remote) : allow_rem;
          let tr = await idx.expandSovereigntyTransitions(g_norm, t0, t1, is_i, rem_i, iv_excl);
          if (!tr || tr.length === 0) continue;
          let has_direct = tr.some(function (pair) { return Number(pair[1].distance_deg || 0.0) === 0.0; });
          let kept = [];
          for (let i = 0; i < tr.length; i++) {
            let t_sub = Math.trunc(tr[i][0]);
            let match = tr[i][1];
            let d_deg = Number(match.distance_deg || 0.0);
            if (!rem_i && has_direct && d_deg > 0.0) continue;
            let sid = Math.trunc(match.state_id);
            let sub_end = (i + 1 < tr.length) ? Math.trunc(tr[i + 1][0]) : t1;
            if (sub_end <= t_sub) continue;
            let sub_spans = (!is_i && !rem_i && d_deg === 0.0 && t_sub < clip_cutoff_ts)
              ? (await clipToDefactoEpochs(g_norm, sid, t_sub, sub_end))
              : [[t_sub, sub_end, g_norm]];
            for (let s_i = 0; s_i < sub_spans.length; s_i++) {
              let ca = sub_spans[s_i][0];
              let cb = sub_spans[s_i][1];
              let cg = sub_spans[s_i][2];
              if (cb <= ca || !cg) continue;
              if (Math.trunc(arg1_adm) === 1 && !iv.allow_large_constituent) {
                let [is_dup, dup_sid] = await idx.checkSovereignDuplicate(cg, ca, 0.90);
                if (is_dup && dup_sid === sid) continue;
              }
              let last = kept.length > 0 ? kept[kept.length - 1] : null;
              if (
                last && last.state_id_override === sid
                && last.name === iv.name && last.endonym === iv.endonym
                && last.source === iv.source && (await pl.geomEquals(last.geom, cg))
              ) {
                last.t_end = cb;
              } else {
                let iv_sub = Object.assign({}, iv, {
                  geom: cg,
                  state_id_override: sid,
                  t_end: cb,
                  t_start: ca
                });
                kept.push(iv_sub);
              }
            }
          }
          for (let k = 0; k < kept.length; k++) resolved_ivs.push(kept[k]);
        }

        if (resolved_ivs.length === 0) {
          excluded.push({ adm_level: arg1_adm, entity_uid: arg0_uid, reason: "no_active_defacto_polity" });
          return;
        }
        let [events, reason] = await sc.resolveTimelineWithDefacto(resolved_ivs, idx, is_isl_default, allow_rem);
        if (!events || events.length === 0) {
          excluded.push({ adm_level: arg1_adm, entity_uid: arg0_uid, reason: reason });
          return;
        }
        let rec = {
          adm_level: Math.trunc(arg1_adm),
          allow_remote_polity: allow_rem,
          entity_uid: arg0_uid,
          is_island: is_isl_default,
          region: "PRETA",
          timeline: events
        };
        if (arg5_crk) rec.cross_region_key = arg5_crk;
        records.push(rec);
        if (records.length % 500 === 0) {
          console.log(`[extract_preta] Resolved ${records.length} entities (excluded=${excluded.length})...`);
        }
      };

      let defactoUnion = async function (arg0_sid, arg1_yr, arg2_mo, arg3_day) {
        let mo = (arg2_mo !== undefined) ? arg2_mo : 7;
        let day = (arg3_day !== undefined) ? arg3_day : 1;
        let t_probe = pl.ts(arg1_yr, mo, day);
        let gs = [];
        for (let i = 0; i < idx.intervals.length; i++) {
          let iv = idx.intervals[i];
          if (Math.trunc(iv.state_id) === Math.trunc(arg0_sid) && iv.t_start <= t_probe && t_probe < iv.t_end) {
            gs.push(idx.getGeom(iv.geom_idx));
          }
        }
        if (gs.length === 0) return null;
        let hole_thresh = (Math.trunc(arg0_sid) === 4196) ? 1000.0 : 1.5;
        return pl.stripSmallInteriors(await lib.uGeoms(gs), hole_thresh);
      };

      //Return statement
      return { defactoUnion, emit, excluded, getOhm, idx, records, srcs: meta.sources };
    },

    /**
     * Extracts Sections 1 (Inca Huamanis) & 2 (Colonial Portuguese Brazil 1534-1822).
     * @alias preta_col_bra.extractIncaAndColonialBrazil
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractIncaAndColonialBrazil (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let hist_env = data.preta_hist_env;

      // 1. Pre-Columbian Inca Huamanis inside PRETA (1439-1533)
      let inca_meta = meta.inca_huamanis;
      let inca_raw = await ctx.getOhm(1500, new Set(Object.keys(inca_meta)), null, ["2", "4"]);
      let inca_clipped = {};
      for (let [nm, g_raw] of Object.entries(inca_raw).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let gc = await pl.keepSignificantComponents(await lib.clipGeom(g_raw, hist_env), 0.02);
        if (gc) inca_clipped[nm] = gc;
      }
      if (inca_clipped.Antisuyo) {
        let other_inca_u = await lib.uGeoms(Object.entries(inca_clipped).filter(function (e) { return e[0] !== "Antisuyo"; }).map(function (e) { return e[1]; }));
        if (other_inca_u) {
          inca_clipped.Antisuyo = await pl.keepSignificantComponents(await lib.diffGeom(inca_clipped.Antisuyo, other_inca_u), 0.02);
        }
      }
      for (let [nm, gc] of Object.entries(inca_clipped).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!gc) continue;
        let im = inca_meta[nm];
        let slug = pl.normKey(nm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::INCA_${slug}`, 1, [{
          adm_level: 1,
          endonym: im.endonym,
          geom: gc,
          name: im.name,
          source: srcs.inca_ohm,
          t_end: pl.ts(1533, 8, 29),
          t_start: pl.ts(1439, 1, 1)
        }], false, false, im.crk, [4191]);
      }

      // 2A. 1534-1621: 15 Capitanias Hereditarias
      let g_4196_1600 = await ctx.defactoUnion(4196, 1600);
      let g_4196_1620 = await ctx.defactoUnion(4196, 1620);
      let cap_meta = meta.capitanias_1534;
      let cap_geoms_south = {};
      let cap_geoms_north = {};
      for (let i = 0; i < data.cap_1534.length; i++) {
        let cap = data.cap_1534[i];
        let code = cap.code;
        let cm = cap_meta[code];
        if (!cm || !cap.geom) continue;
        let is_north = Boolean(cm.north);
        let clip_mask = is_north ? g_4196_1620 : g_4196_1600;
        let g_cap = clip_mask ? (await pl.keepSignificantComponents(await lib.clipGeom(cap.geom, clip_mask), 0.005)) : cap.geom;
        if (!g_cap) continue;
        if (is_north) cap_geoms_north[code] = g_cap;
        else cap_geoms_south[code] = g_cap;
      }

      if (g_4196_1600 && Object.keys(cap_geoms_south).length > 0) {
        let south_u = await lib.uGeoms(Object.values(cap_geoms_south));
        let rem_south = await lib.clipGeom(await lib.diffGeom(g_4196_1600, south_u), GeosFramework.makeBox(-52.5, -30.5, -34.0, -2.5));
        if (rem_south) {
          if (cap_geoms_south.cbr1600_santana) {
            let san_part = await lib.clipGeom(rem_south, GeosFramework.makeBox(-52.5, -30.5, -40.0, -25.54));
            if (san_part) {
              cap_geoms_south.cbr1600_santana = await lib.uGeoms([cap_geoms_south.cbr1600_santana, san_part]);
              rem_south = await lib.diffGeom(rem_south, san_part);
            }
          }
          if (cap_geoms_south.cbr1600_sao_vicente_2 && rem_south) {
            let sv2_part = await lib.clipGeom(rem_south, GeosFramework.makeBox(-52.5, -25.54, -46.5, -23.83));
            if (sv2_part) {
              cap_geoms_south.cbr1600_sao_vicente_2 = await lib.uGeoms([cap_geoms_south.cbr1600_sao_vicente_2, sv2_part]);
              rem_south = await lib.diffGeom(rem_south, sv2_part);
            }
          }
          if (rem_south) {
            let rem_parts = (rem_south.type === "Polygon")
              ? [rem_south]
              : (rem_south.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
            let south_codes = Object.keys(cap_geoms_south);
            for (let i = 0; i < rem_parts.length; i++) {
              let rp = rem_parts[i];
              if (pl.geomAreaSync(rp) <= 1e-6) continue;
              let best_c = south_codes[0];
              let best_d = Infinity;
              for (let x = 0; x < south_codes.length; x++) {
                let c = south_codes[x];
                let d = await GeosFramework.distance(rp, cap_geoms_south[c]);
                if (d < best_d) {
                  best_d = d;
                  best_c = c;
                }
              }
              cap_geoms_south[best_c] = await lib.uGeoms([cap_geoms_south[best_c], rp]);
            }
          }
        }
      }

      let makeDisjoint = async function (gmap) {
        let taken = null;
        for (let code of Object.keys(gmap).sort()) {
          let g_c = gmap[code];
          if (taken) g_c = await lib.diffGeom(g_c, taken);
          g_c = await pl.keepSignificantComponents(g_c, 0.005);
          if (!g_c) {
            delete gmap[code];
            continue;
          }
          gmap[code] = g_c;
          taken = taken ? (await lib.uGeoms([taken, g_c])) : g_c;
        }
      };
      await makeDisjoint(cap_geoms_south);
      await makeDisjoint(cap_geoms_north);

      for (let pair of [[false, cap_geoms_south], [true, cap_geoms_north]]) {
        let t0 = pair[0] ? pl.ts(1616, 1, 1) : pl.ts(1534, 3, 10);
        for (let [code, g_cap] of Object.entries(pair[1]).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let cm = cap_meta[code];
          await ctx.emit(`PRETA::CAP1534_${code}`, 1, [{
            adm_level: 1,
            endonym: cm.endonym,
            geom: g_cap,
            name: cm.name,
            source: srcs.capitanias_1534,
            t_end: pl.ts(1621, 6, 13),
            t_start: t0
          }], false, false, null, [4191]);
        }
      }

      // 2B. 1621-1750: Captaincies of Estado do Brasil & Estado do Maranhao
      let g72 = data.geobr[1872];
      let b50 = data.bra_1750;
      let g_4196_1700 = await ctx.defactoUnion(4196, 1700);
      let g_4196_1800 = await ctx.defactoUnion(4196, 1800);
      let bahia_full_72 = g72.Bahia;
      let ilheus_72 = await lib.clipGeom(bahia_full_72, GeosFramework.makeBox(-46.5, -15.5, -37.0, -13.1));
      let porto_seguro_72 = await lib.clipGeom(bahia_full_72, GeosFramework.makeBox(-46.5, -18.5, -37.0, -15.5));
      let bahia_north_72 = await lib.diffGeom(bahia_full_72, await lib.uGeoms([ilheus_72, porto_seguro_72].filter(Boolean)));

      let buildColBraGeom = async function (arg0_cname, arg1_pnames, arg2_year) {
        let yr = (arg2_year !== undefined) ? arg2_year : 1700;
        if (arg0_cname === "Capitania de Ilheus") return pl.keepSignificantComponents(ilheus_72, 0.02);
        if (arg0_cname === "Capitania de Porto Seguro") return pl.keepSignificantComponents(porto_seguro_72, 0.02);
        if (arg0_cname === "Capitania da Bahia" && arg1_pnames.includes("Bahia") && yr < 1761) {
          let parts = [bahia_north_72];
          for (let i = 0; i < arg1_pnames.length; i++) {
            let p = arg1_pnames[i];
            if (p !== "Bahia" && g72[p]) parts.push(g72[p]);
          }
          if (yr >= 1759 && porto_seguro_72) parts.push(porto_seguro_72);
          return pl.keepSignificantComponents(await lib.uGeoms(parts.filter(Boolean)), 0.02);
        }
        let g = await lib.uGeoms(arg1_pnames.map(function (p) { return g72[p]; }).filter(Boolean));
        return g ? (await pl.keepSignificantComponents(g, 0.02)) : null;
      };

      let col_bra_meta = meta.colonial_bra_names;
      let bra_17c_regimes = [
        [pl.ts(1621, 6, 13), pl.ts(1709, 11, 9), 1700, [
          ["Capitania do Grao-Para", ["Amazonas", "Pará"]],
          ["Capitania do Maranhao", ["Maranhão", "Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]],
          ["Capitania do Rio Grande", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]],
          ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]],
          ["Capitania de Ilheus", []],
          ["Capitania de Porto Seguro", []],
          ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro", "Minas Geraes"]],
          ["Capitania de Sao Vicente", ["São Paulo", "Goyaz", "Matto Grosso", "Paraná", "Santa Catharina", "Rio Grande do Sul"]]
        ]],
        [pl.ts(1709, 11, 9), pl.ts(1720, 12, 2), 1715, [
          ["Capitania do Grao-Para", ["Amazonas", "Pará"]],
          ["Capitania do Maranhao", ["Maranhão", "Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]],
          ["Capitania do Rio Grande", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]],
          ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]],
          ["Capitania de Ilheus", []],
          ["Capitania de Porto Seguro", []],
          ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]],
          ["Capitania de Sao Paulo e Minas de Ouro", ["São Paulo", "Minas Geraes", "Goyaz", "Matto Grosso", "Paraná", "Santa Catharina", "Rio Grande do Sul"]]
        ]],
        [pl.ts(1720, 12, 2), pl.ts(1738, 8, 11), 1730, [
          ["Capitania do Grao-Para", ["Amazonas", "Pará"]],
          ["Capitania do Maranhao", ["Maranhão", "Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]],
          ["Capitania do Rio Grande", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]],
          ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]],
          ["Capitania de Ilheus", []],
          ["Capitania de Porto Seguro", []],
          ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]],
          ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná", "Goyaz", "Matto Grosso", "Santa Catharina", "Rio Grande do Sul"]]
        ]],
        [pl.ts(1738, 8, 11), pl.ts(1750, 1, 13), 1745, [
          ["Capitania do Grao-Para", ["Amazonas", "Pará"]],
          ["Capitania do Maranhao", ["Maranhão", "Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]],
          ["Capitania do Rio Grande", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]],
          ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]],
          ["Capitania de Ilheus", []],
          ["Capitania de Porto Seguro", []],
          ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]],
          ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná", "Goyaz", "Matto Grosso"]],
          ["Capitania de Santa Catarina", ["Santa Catharina"]],
          ["Comandancia do Rio Grande de Sao Pedro", ["Rio Grande do Sul"]]
        ]]
      ];

      let col17c_by_name = {};
      let west_keys_17c = ["Grao-Para", "Sao Paulo", "Sao Vicente", "Maranhao", "Rio Grande de Sao Pedro"];
      let g_4196_1700_buf = g_4196_1700 ? (await GeosFramework.buffer(g_4196_1700, 0.08)) : null;
      for (let i = 0; i < bra_17c_regimes.length; i++) {
        let reg_item = bra_17c_regimes[i];
        let t0 = reg_item[0];
        let t1 = reg_item[1];
        let ref_yr = reg_item[2];
        let grp = reg_item[3];
        for (let x = 0; x < grp.length; x++) {
          let cname = grp[x][0];
          let pnames = grp[x][1];
          let g = await buildColBraGeom(cname, pnames, ref_yr);
          if (!g) continue;
          if (g_4196_1700_buf && west_keys_17c.some(function (k) { return cname.includes(k); })) {
            let g_c = await pl.keepSignificantComponents(await lib.clipGeom(g, g_4196_1700_buf), 0.03);
            if (g_c) g = await pl.stripSmallInteriors(g_c, 1.5);
          }
          let cm = col_bra_meta[cname];
          if (!col17c_by_name[cname]) col17c_by_name[cname] = [];
          col17c_by_name[cname].push({
            adm_level: 1,
            endonym: cm.endonym,
            geom: g,
            name: cm.name,
            source: `${srcs.ibge_geobr}; ${srcs.brasil_1750}`,
            t_end: t1,
            t_start: t0
          });
        }
      }
      for (let [cname, ivs] of Object.entries(col17c_by_name).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let slug = pl.normKey(cname).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::BRACOL17C_${slug}`, 1, ivs, false, false, null, [4191]);
      }

      // 2C. 1750-1777: Colonial Brazil 1750 Plate
      for (let [cname, g_raw] of Object.entries(b50).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!g_raw) continue;
        let g = await pl.stripSmallInteriors(g_raw, 1.5);
        if (cname === "Capitania da Bahia" && ilheus_72 && porto_seguro_72) {
          let g_pre59 = await pl.keepSignificantComponents(await lib.diffGeom(g, await lib.uGeoms([ilheus_72, porto_seguro_72])), 0.03);
          let g_59_61 = await pl.keepSignificantComponents(await lib.diffGeom(g, ilheus_72), 0.03);
          let cm = col_bra_meta[cname];
          let bah_ivs = [];
          if (g_pre59) bah_ivs.push({ adm_level: 1, endonym: cm.endonym, geom: g_pre59, name: cm.name, source: srcs.brasil_1750, t_end: pl.ts(1759, 4, 18), t_start: pl.ts(1750, 1, 13) });
          if (g_59_61) bah_ivs.push({ adm_level: 1, endonym: cm.endonym, geom: g_59_61, name: cm.name, source: srcs.brasil_1750, t_end: pl.ts(1761, 4, 8), t_start: pl.ts(1759, 4, 18) });
          bah_ivs.push({ adm_level: 1, endonym: cm.endonym, geom: g, name: cm.name, source: srcs.brasil_1750, t_end: pl.ts(1777, 10, 1), t_start: pl.ts(1761, 4, 8) });
          await ctx.emit("PRETA::BRA1750_capitania_da_bahia", 1, bah_ivs, false, false, null, [4191]);
          continue;
        }
        let cm = col_bra_meta[cname];
        let slug = pl.normKey(cname).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::BRA1750_${slug}`, 1, [
          { adm_level: 1, endonym: cm.endonym, geom: g, name: cm.name, source: srcs.brasil_1750, state_id_override: 4196, t_end: pl.ts(1755, 1, 1), t_start: pl.ts(1750, 1, 13) },
          { adm_level: 1, allow_remote: false, endonym: cm.endonym, geom: g, name: cm.name, source: srcs.brasil_1750, t_end: pl.ts(1777, 10, 1), t_start: pl.ts(1755, 1, 1) }
        ], false, cname.includes("Mato Grosso"), null, [4191]);
      }
      if (ilheus_72) {
        await ctx.emit("PRETA::BRA1750_capitania_de_ilheus", 1, [{
          adm_level: 1,
          endonym: col_bra_meta["Capitania de Ilheus"].endonym,
          geom: ilheus_72,
          name: col_bra_meta["Capitania de Ilheus"].name,
          source: `${srcs.ibge_geobr}; ${srcs.brasil_1750}`,
          t_end: pl.ts(1761, 4, 8),
          t_start: pl.ts(1750, 1, 13)
        }], false, false, null, [4191]);
      }
      if (porto_seguro_72) {
        await ctx.emit("PRETA::BRA1750_capitania_de_porto_seguro", 1, [{
          adm_level: 1,
          endonym: col_bra_meta["Capitania de Porto Seguro"].endonym,
          geom: porto_seguro_72,
          name: col_bra_meta["Capitania de Porto Seguro"].name,
          source: `${srcs.ibge_geobr}; ${srcs.brasil_1750}`,
          t_end: pl.ts(1759, 4, 18),
          t_start: pl.ts(1750, 1, 13)
        }], false, false, null, [4191]);
      }

      // 2D. 1777-1822: Late Colonial & Kingdom of Brazil Captaincies
      let bra_late_regimes = [
        [pl.ts(1777, 10, 1), pl.ts(1799, 1, 17), 1785, [
          ["Capitania de Sao Jose do Rio Negro", ["Amazonas"]], ["Capitania do Grao-Para", ["Pará"]],
          ["Capitania do Maranhao", ["Maranhão"]], ["Capitania do Piaui", ["Piauhy"]],
          ["Capitania de Pernambuco", ["Pernambuco", "Alagôas", "Ceará", "Rio Grande do Norte", "Parahyba"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]], ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]], ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Goias", ["Goyaz"]], ["Capitania de Mato Grosso", ["Matto Grosso"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná"]], ["Capitania de Santa Catarina", ["Santa Catharina"]],
          ["Capitania do Rio Grande de Sao Pedro", ["Rio Grande do Sul"]]
        ]],
        [pl.ts(1799, 1, 17), pl.ts(1807, 9, 19), 1803, [
          ["Capitania de Sao Jose do Rio Negro", ["Amazonas"]], ["Capitania do Grao-Para", ["Pará"]],
          ["Capitania do Maranhao", ["Maranhão"]], ["Capitania do Piaui", ["Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]], ["Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]], ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]], ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]], ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Goias", ["Goyaz"]], ["Capitania de Mato Grosso", ["Matto Grosso"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná"]], ["Capitania de Santa Catarina", ["Santa Catharina"]],
          ["Capitania do Rio Grande de Sao Pedro", ["Rio Grande do Sul"]]
        ]],
        [pl.ts(1807, 9, 19), pl.ts(1817, 9, 16), 1812, [
          ["Capitania de Sao Jose do Rio Negro", ["Amazonas"]], ["Capitania do Grao-Para", ["Pará"]],
          ["Capitania do Maranhao", ["Maranhão"]], ["Capitania do Piaui", ["Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]], ["Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]], ["Capitania de Pernambuco", ["Pernambuco", "Alagôas"]],
          ["Capitania da Bahia", ["Bahia", "Sergipe"]], ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]], ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Goias", ["Goyaz"]], ["Capitania de Mato Grosso", ["Matto Grosso"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná"]], ["Capitania de Santa Catarina", ["Santa Catharina"]],
          ["Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]]
        ]],
        [pl.ts(1817, 9, 16), pl.ts(1820, 7, 8), 1818, [
          ["Capitania de Sao Jose do Rio Negro", ["Amazonas"]], ["Capitania do Grao-Para", ["Pará"]],
          ["Capitania do Maranhao", ["Maranhão"]], ["Capitania do Piaui", ["Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]], ["Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]], ["Capitania de Pernambuco", ["Pernambuco"]],
          ["Capitania das Alagoas", ["Alagôas"]], ["Capitania da Bahia", ["Bahia", "Sergipe"]],
          ["Capitania do Espirito Santo", ["Espirito Santo"]], ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]],
          ["Capitania de Minas Gerais", ["Minas Geraes"]], ["Capitania de Goias", ["Goyaz"]],
          ["Capitania de Mato Grosso", ["Matto Grosso"]], ["Capitania de Sao Paulo", ["São Paulo", "Paraná"]],
          ["Capitania de Santa Catarina", ["Santa Catharina"]], ["Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]]
        ]],
        [pl.ts(1820, 7, 8), pl.ts(1822, 9, 7), 1821, [
          ["Capitania de Sao Jose do Rio Negro", ["Amazonas"]], ["Capitania do Grao-Para", ["Pará"]],
          ["Capitania do Maranhao", ["Maranhão"]], ["Capitania do Piaui", ["Piauhy"]],
          ["Capitania do Ceara", ["Ceará"]], ["Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]],
          ["Capitania da Paraiba", ["Parahyba"]], ["Capitania de Pernambuco", ["Pernambuco"]],
          ["Capitania das Alagoas", ["Alagôas"]], ["Capitania de Sergipe", ["Sergipe"]],
          ["Capitania da Bahia", ["Bahia"]], ["Capitania do Espirito Santo", ["Espirito Santo"]],
          ["Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]], ["Capitania de Minas Gerais", ["Minas Geraes"]],
          ["Capitania de Goias", ["Goyaz"]], ["Capitania de Mato Grosso", ["Matto Grosso"]],
          ["Capitania de Sao Paulo", ["São Paulo", "Paraná"]], ["Capitania de Santa Catarina", ["Santa Catharina"]],
          ["Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]]
        ]]
      ];
      let g_4196_1800_buf = g_4196_1800 ? (await GeosFramework.buffer(g_4196_1800, 0.08)) : null;
      let col_late_by_name = {};
      for (let i = 0; i < bra_late_regimes.length; i++) {
        let r_item = bra_late_regimes[i];
        let t0 = r_item[0];
        let t1 = r_item[1];
        let ref_yr = r_item[2];
        let grp = r_item[3];
        for (let x = 0; x < grp.length; x++) {
          let cname = grp[x][0];
          let pnames = grp[x][1];
          let g = await buildColBraGeom(cname, pnames, ref_yr);
          if (!g) continue;
          if (cname === "Capitania de Sao Jose do Rio Negro" && g_4196_1800_buf && t0 < pl.ts(1810, 1, 1)) {
            let g_c = await pl.keepSignificantComponents(await lib.clipGeom(g, g_4196_1800_buf), 0.03);
            if (g_c) g = g_c;
          }
          let cm = col_bra_meta[cname];
          let nm = (t0 >= pl.ts(1820, 7, 8)) ? cm.name.replace(/Captaincy/g, "Province") : cm.name;
          let endo = (t0 >= pl.ts(1820, 7, 8)) ? cm.endonym.replace(/Capitania/g, "Província") : cm.endonym;
          let canon_k = (cname === "Capitania do Rio Grande de Sao Pedro") ? "Capitania de Sao Pedro do Rio Grande do Sul" : cname;
          if (!col_late_by_name[canon_k]) col_late_by_name[canon_k] = [];
          col_late_by_name[canon_k].push({ adm_level: 1, endonym: endo, geom: g, name: nm, source: srcs.ibge_geobr, t_end: t1, t_start: t0 });
        }
      }
      for (let [cname, ivs] of Object.entries(col_late_by_name).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let slug = pl.normKey(cname).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::BRACOL18C_${slug}`, 1, ivs, false, false, null, [4191]);
      }
      console.log(`[extract_preta] Section 1-2 (Inca + Colonial Brazil) complete: ${ctx.records.length} entities`);
    },

    /**
     * Extracts Section 3 (Spanish Colonial South America in PRETA 1535-1825).
     * @alias preta_col_bra.extractHgisIndias
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractHgisIndias (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let hgis = data.hgis_provs;
      let hgis_sub = data.hgis_sub;
      let hgis_part = data.hgis_partidos;
      let hist_env = data.preta_hist_env;
      let chaco_env = data.preta_chaco_env || hist_env;

      let early_meta = meta.hgis_early_audiencias;
      let lima_extra = ["Chachapoyas", "Luya y Chillaos", "Moyobamba"].filter(function (k) { return Boolean(hgis_sub[k]); }).map(function (k) { return hgis_sub[k]; });
      let early_specs = [
        ["charcas", [["CHA", "La Paz"], ["CHA", "Cochabamba"], ["CHA", "Charcas"]], []],
        ["santa_cruz", [["CHA", "Moxos"], ["CHA", "Chiquitos"]], []],
        ["paraguay_rpl", [["RPL", "Paraguay"], ["RPL", "Misiones"], ["RPL", "Chaco"]], []],
        ["quito_maynas", [["QUI", "Quijos"], ["QUI", "Maynas"], ["QUI", "Jaen"]], []],
        ["lima", [["PER", "Cuzco"], ["PER", "Puno"], ["PER", "Arequipa"], ["PER", "Huamanga"], ["PER", "Tarma"], ["PER", "Trujillo"], ["PER", "Paititi"]], lima_extra]
      ];
      for (let i = 0; i < early_specs.length; i++) {
        let sk = early_specs[i][0];
        let pkeys = early_specs[i][1];
        let ex_gs = early_specs[i][2];
        let parts = pkeys.map(function (k) { return hgis[`${k[0]}|${k[1]}`]; }).filter(Boolean).concat(ex_gs);
        let g = await pl.keepSignificantComponents(await lib.clipGeom(await lib.uGeoms(parts), sk === "paraguay_rpl" ? chaco_env : hist_env), 0.08);
        if (!g) continue;
        let em = early_meta[sk];
        await ctx.emit(`PRETA::ESP1600_${sk}`, 1, [{
          adm_level: 1,
          endonym: em.endonym,
          geom: g,
          name: em.name,
          source: srcs.hgis_indias,
          t_end: pl.ts(1701, 1, 1),
          t_start: pl.ts(1535, 1, 1)
        }], false, false, em.crk, [4196, 4040, 4437]);
      }

      let corr16_meta = meta.hgis_16c_corregimientos;
      for (let [ckey, cm] of Object.entries(corr16_meta).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let sep = ckey.indexOf("|");
        let reg = ckey.slice(0, sep);
        let prov = ckey.slice(sep + 1);
        let g_raw = (reg === "SUB") ? hgis_sub[prov] : hgis[`${reg}|${prov}`];
        if (!g_raw) continue;
        let g_c = await pl.keepSignificantComponents(await lib.clipGeom(g_raw, prov === "Chaco" ? chaco_env : hist_env), 0.03);
        if (!g_c) continue;
        let slug = pl.normKey(`${reg}_${prov}`).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::ESP1600_CORR_${slug}`, 2, [{
          adm_level: 2,
          endonym: cm.endonym,
          geom: g_c,
          name: cm.name,
          source: srcs.hgis_indias,
          t_end: pl.ts(1701, 1, 1),
          t_start: pl.ts(1565, 1, 1)
        }], false, false, null, [4196, 4040, 4437]);
      }

      let p18_meta = meta.hgis_18c_provinces;
      let p18_excl = [4196, 6020, 6122, 5944, 6089, 6123, 6147, 5922, 6097];
      for (let [pkey, pm] of Object.entries(p18_meta).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let sep = pkey.indexOf("|");
        let reg = pkey.slice(0, sep);
        let prov = pkey.slice(sep + 1);
        let g_raw = hgis[`${reg}|${prov}`];
        if (!g_raw) continue;
        let g = await pl.keepSignificantComponents(await lib.clipGeom(g_raw, (reg === "RPL" && prov === "Chaco") ? chaco_env : hist_env), 0.04);
        if (!g) continue;
        let t_end = (reg === "RPL" && prov === "Paraguay")
          ? pl.ts(1811, 5, 14)
          : ((reg === "PER" || reg === "QUI") ? pl.ts(1821, 7, 28) : pl.ts(1825, 8, 6));
        let ivs_m = (reg === "QUI" && prov === "Maynas")
          ? [
              { adm_level: 1, endonym: "Gobernación y Misiones de Maynas", geom: g, name: "Governorate of Maynas", source: srcs.hgis_indias, t_end: pl.ts(1802, 7, 15), t_start: pl.ts(1701, 1, 1) },
              { adm_level: 1, endonym: pm.endonym, geom: g, name: pm.name, source: srcs.hgis_indias, t_end: t_end, t_start: pl.ts(1802, 7, 15) }
            ]
          : [{ adm_level: 1, endonym: pm.endonym, geom: g, name: pm.name, source: srcs.hgis_indias, t_end: t_end, t_start: pl.ts(1701, 1, 1) }];
        let slug = pl.normKey(prov).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::HGIS18C_${reg}_${slug}`, 1, ivs_m, false, false, pm.crk, p18_excl);
      }

      let sub_meta = meta.hgis_subprovinces;
      let sub_specs = [
        ["Chachapoyas", pl.ts(1701, 1, 1), pl.ts(1784, 7, 7)],
        ["Luya y Chillaos", pl.ts(1701, 1, 1), pl.ts(1775, 1, 1)],
        ["Moyobamba", pl.ts(1784, 7, 7), pl.ts(1821, 7, 28)]
      ];
      for (let i = 0; i < sub_specs.length; i++) {
        let snm = sub_specs[i][0];
        let g = await pl.keepSignificantComponents(await lib.clipGeom(hgis_sub[snm], hist_env), 0.03);
        if (!g) continue;
        let sm = sub_meta[snm];
        let slug = pl.normKey(snm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::HGIS_SUB_${slug}`, 2, [{
          adm_level: 2,
          endonym: sm.endonym,
          geom: g,
          name: sm.name,
          source: srcs.hgis_indias,
          t_end: sub_specs[i][2],
          t_start: sub_specs[i][1]
        }], false, false, null, [4196, 6123]);
      }

      let partido_fixes = TABLES.partido_fixes || {};
      let part_skip_pfxs = ["Fronteras", "Estancias", "estancias", "Tierras", "Pampas"];
      for (let [pkey, pg] of Object.entries(hgis_part).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let parts = pkey.split("|");
        let reg = parts[0];
        let prov = parts[1];
        let pnm = parts.slice(2).join("|");
        if (part_skip_pfxs.some(function (px) { return pnm.startsWith(px); })) continue;
        let gc = await pl.keepSignificantComponents(await lib.clipGeom(pg, (reg === "RPL" && prov === "Chaco") ? chaco_env : hist_env), 0.02);
        if (!gc) continue;
        let clean_p = partido_fixes[pnm] || pnm.replace(/-/g, " ");
        let t_end = (reg === "RPL" && prov === "Paraguay")
          ? pl.ts(1811, 5, 14)
          : (reg === "QUI" ? pl.ts(1821, 7, 28) : pl.ts(1825, 8, 6));
        let slug = pl.normKey(`${reg}_${prov}_${clean_p}`).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::HGIS_PART_${slug}`, 2, [{
          adm_level: 2,
          endonym: `Partido de ${clean_p}`,
          geom: gc,
          name: `Partido of ${clean_p}`,
          source: srcs.hgis_indias,
          t_end: t_end,
          t_start: pl.ts(1701, 1, 1)
        }], false, false, null, p18_excl);
      }
      console.log(`[extract_preta] Section 3 (HGIS Indias) complete: ${ctx.records.length} entities`);
    },

    extractBrazilPostIndep: bra_post.extractBrazilPostIndep
  };

  module.exports = preta_col_bra;
}
