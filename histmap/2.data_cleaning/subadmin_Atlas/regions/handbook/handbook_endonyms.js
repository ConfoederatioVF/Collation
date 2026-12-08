//Import modules
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let hu = require(path.join(__dirname, "handbook_utils.js"));

//Initialise constants
let ARABIC_PURE_RE = /^[\u0621-\u064A\u064B-\u065F\u0660-\u0669\u0670\u0671\s\-\.\(\)\'\/،0-9]+$/;
let ARMENIAN_RE = /^[\u0530-\u058F\s\-\.\(\)\'\/]+$/;
let GEORGIAN_RE = /^[\u10A0-\u10FF\s\-\.\(\)\'\/]+$/;
let GREEK_RE = /^[\u0370-\u03FF\u1F00-\u1FFF\s\-\.\(\)\'\/]+$/;
let HEBREW_RE = /^[\u0590-\u05FF\s\-\.\(\)\'\"\/]+$/;
let NON_ARABIC_PERSO_RE = /[\u06c1\u06d2\u0679\u0688\u0691\u06ba\u06d5\u06c6\u06ce\u06b5\u06a4\u067e\u0686\u0698\u06af\u06a9\u06ab\u06bc\u06d0\u06cd\u06c7]/;
let PERSIAN_PURE_RE = /^[\u0621-\u064A\u067E\u0686\u0698\u06AF\u06A9\u06CC\u064B-\u065F\u0660-\u0669\u06F0-\u06F9\s\-\.\(\)\'\/،0-9]+$/;

//Initialise functions
{
  let asArray = function (arg0_v) {
    if (arg0_v === undefined || arg0_v === null) return [];
    //Return statement
    return Array.isArray(arg0_v) ? arg0_v : [arg0_v];
  };

  let extractXmlText = function (arg0_node) {
    if (arg0_node === undefined || arg0_node === null) return "";
    if (typeof arg0_node === "string" || typeof arg0_node === "number") return String(arg0_node);
    if (Array.isArray(arg0_node)) return arg0_node.map(extractXmlText).join("");
    if (typeof arg0_node === "object") {
      if (arg0_node["#text"] !== undefined) return String(arg0_node["#text"]);
      let out = "";
      for (let [k, v] of Object.entries(arg0_node)) {
        if (!k.startsWith("@_")) out += extractXmlText(v);
      }
      //Return statement
      return out;
    }
    //Return statement
    return "";
  };

  /**
   * Resolves authentic native-script endonyms from curated metadata, census HTMLs, GeoNames, HDX, and CAPMAS.
   */
  class EndonymResolver {
    /**
     * @param {Object} arg0_meta
     */
    constructor (arg0_meta) {
      //Convert from parameters
      let meta = arg0_meta;

      //Declare local instance variables
      this.adm1_exact = {};
      this.adm1_norm = {};
      this.adm2_exact = {};
      this.adm2_norm = {};
      this.citypop_map = {};
      this.egy_sec_map = {};
      this.geonames_adm2_names = {};
      this.geonames_names = {};
      this.geonames_pts = {};
      this.hdx_adm2_map = {};
      this.hist_maps = meta.historical_endonyms || {};
      this.meta = meta;

      //Function body
      for (let [iso, mp] of Object.entries(meta.modern_adm1_endonyms || {})) {
        this.adm1_exact[iso] = Object.assign({}, mp);
        this.adm1_norm[iso] = {};
        for (let [k, v] of Object.entries(mp)) {
          let nk = hu.normKey(k);
          if (nk) this.adm1_norm[iso][nk] = v;
        }
      }
      for (let [iso, mp] of Object.entries(meta.modern_adm2_endonyms || {})) {
        this.adm2_exact[iso] = Object.assign({}, mp);
        this.adm2_norm[iso] = {};
        for (let [k, v] of Object.entries(mp)) {
          let nk = hu.normKey(k);
          if (nk) this.adm2_norm[iso][nk] = v;
        }
      }
    }

    /**
     * Loads CityPopulation HTML, HDX XLSX + CAPMAS DBF, and GeoNames tables.
     * @alias EndonymResolver.init
     */
    async init () {
      this.citypop_map = this._loadCitypopNative();
      this.hdx_adm2_map = await this._loadHdxXlsxAll();
      this.egy_sec_map = this.hdx_adm2_map.EGY || {};
      let gn = this._loadGeonamesNative();
      this.geonames_pts = gn.pts_by_iso;
      this.geonames_names = gn.names_by_iso;
      this.geonames_adm2_names = gn.adm2_names_by_iso;
    }

    /**
     * Strips excess whitespace and non-breaking spaces from endonyms.
     * @alias EndonymResolver.cleanEndoWs
     */
    static cleanEndoWs (arg0_text) {
      //Return statement
      return String(arg0_text || "").replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
    }

    /**
     * Converts an Excel column reference (e.g. `C12`) into a zero-based column index.
     * @alias EndonymResolver.xlsxColIdx
     */
    static xlsxColIdx (arg0_cell_ref) {
      let m = String(arg0_cell_ref || "").match(/^([A-Z]+)/);
      if (!m) return null;
      let n = 0;
      for (let i = 0; i < m[1].length; i++) n = n*26 + (m[1].charCodeAt(i) - 64);
      //Return statement
      return n - 1;
    }

    /**
     * Validates that a candidate native string strictly matches the territory's official script.
     * @alias EndonymResolver.isValidScript
     */
    isValidScript (arg0_iso, arg1_text) {
      let iso = arg0_iso;
      let t = String(arg1_text || "").replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
      if (!t) return false;
      if (/^(Districte\s+d|District\s+d|Comtat\s+d|Raionul\s+|Canton\s+d|Municipi\s+d|Provincia\s+d|Arrondissement\s+|Rayon\s+de\s+)/i.test(t)) {
        return false;
      }
      if (iso === "IRN") {
        //Return statement
        return PERSIAN_PURE_RE.test(t) && !/[ەۆێڵڤ]/.test(t) && !t.includes("پارێزگای");
      }
      if (iso === "ISR") return HEBREW_RE.test(t);
      if (iso === "CYP") return GREEK_RE.test(t);
      if (iso === "ARM") return ARMENIAN_RE.test(t);
      if (iso === "GEO") {
        if (t.includes(",") || /[\u0400-\u04FF]/.test(t)) return false;
        //Return statement
        return GEORGIAN_RE.test(t);
      }
      if (iso === "TUR") return /[ğĞüÜşŞıİöÖçÇ]/.test(t);
      if (iso === "AZE") return /[əƏğĞüÜşŞıİöÖçÇ]/.test(t) && !t.toLowerCase().includes("bölgesi");
      if (!ARABIC_PURE_RE.test(t) || NON_ARABIC_PERSO_RE.test(t)) return false;
      let bad_words = ["استان", "شهرستان", "پارێزگای", "ئۆلكىسى", "صوبہ", "ولسوالی", "ضلع", "تحصیل", "ڈویژن"];
      for (let i = 0; i < bad_words.length; i++) {
        if (t.includes(bad_words[i])) return false;
      }
      if (iso === "MAR" && t.includes("البلدية")) return false;
      let toks = t.split(/\s+/);
      for (let i = 0; i < toks.length; i++) {
        let w = toks[i];
        if (w.startsWith("ة") || w.startsWith("اال") || w.startsWith("أوالد") || w === "والد") return false;
      }
      if (t.endsWith("ملا") || t.endsWith("يلا")) return false;
      //Return statement
      return true;
    }

    _loadCitypopNative () {
      let cc_to_iso = hu.getHandbookTables().cc_to_iso;
      let out = {};
      for (let [cc, iso] of Object.entries(cc_to_iso)) {
        if (!out[iso]) out[iso] = {};
        for (let suf of ["_admin.html", "_cities.html"]) {
          let p = path.join(hu.HB_CC, `citypop_${cc}${suf}`);
          if (!fs.existsSync(p) || fs.statSync(p).size < 10000) continue;
          let txt = fs.readFileSync(p, "utf8");
          let $ = lib.loadHtml(txt);
          $("tr").each((_idx, tr) => {
            let rn = $(tr).find("td.rname, th.rname").first();
            let rnat = $(tr).find("td.rnative, th.rnative").first();
            if (rn.length === 0 || rnat.length === 0) return;
            let en_raw = rn.text().replace(/\s+/g, " ").trim();
            let nat = rnat.text().replace(/\u200e/g, "").replace(/\u200f/g, "").replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
            if (!en_raw || !nat || nat.includes("\u00a0") || en_raw === "Name" || !this.isValidScript(iso, nat)) {
              return;
            }
            let cands = [en_raw.replace(/[\[(←→][^\])]*(?:[\])]|$)/g, "").trim()];
            let re_br = /\[([^\]]+)\]/g;
            let m;
            while ((m = re_br.exec(en_raw)) !== null) {
              if (!m[1].includes("←") && !m[1].includes("→")) cands.push(m[1].trim());
            }
            for (let i = 0; i < cands.length; i++) {
              let nk = hu.normKey(cands[i]);
              if (nk && out[iso][nk] === undefined) out[iso][nk] = nat;
            }
          });
        }
      }
      //Return statement
      return out;
    }

    _readXlsxSheetDicts (arg0_path, arg1_sheet_name) {
      let out_rows = [];
      if (!fs.existsSync(arg0_path)) return out_rows;
      try {
        let zf = lib.openZip(arg0_path);
        let sst = [];
        let sst_ent = zf.getEntry("xl/sharedStrings.xml");
        if (sst_ent) {
          let sst_xml = lib.parseXml(sst_ent.getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
          let sis = asArray((sst_xml.sst || {}).si);
          for (let i = 0; i < sis.length; i++) sst.push(extractXmlText(sis[i]));
        }
        let sh_ent = zf.getEntry(arg1_sheet_name);
        if (!sh_ent) return out_rows;
        let sh_xml = lib.parseXml(sh_ent.getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
        let row_elems = asArray(((sh_xml.worksheet || {}).sheetData || {}).row);
        let hdr = null;
        for (let i = 0; i < row_elems.length; i++) {
          let cells = asArray(row_elems[i].c);
          let by_col = {};
          for (let x = 0; x < cells.length; x++) {
            let c = cells[x];
            let ci = EndonymResolver.xlsxColIdx(c["@_r"]);
            if (ci === null) continue;
            let tp = c["@_t"];
            let v = null;
            if (c.v !== undefined && c.v !== null) {
              v = (tp === "s") ? (sst[parseInt(c.v, 10)] || "") : String(c.v);
            } else if (c.is !== undefined) {
              v = extractXmlText(c.is);
            }
            by_col[ci] = v;
          }
          if (hdr === null) {
            hdr = {};
            for (let [ci_s, val] of Object.entries(by_col)) {
              if (val) hdr[ci_s] = String(val).trim();
            }
            continue;
          }
          let row_obj = {};
          for (let [ci_s, val] of Object.entries(by_col)) {
            if (hdr[ci_s] !== undefined) row_obj[hdr[ci_s]] = val;
          }
          out_rows.push(row_obj);
        }
      } catch (_e) {
        //Ignore corrupted/missing workbooks cleanly
      }
      //Return statement
      return out_rows;
    }

    async _loadHdxXlsxAll () {
      let out = {};
      let hdx_dir = path.join(hu.HB_CC, "scraped_hdx_zenodo");
      let specs = hu.getHandbookTables().specs;
      for (let i = 0; i < specs.length; i++) {
        let [iso, fn, sheet, nat_cols, en_cols] = specs[i];
        if (!out[iso]) out[iso] = {};
        let rows = this._readXlsxSheetDicts(path.join(hdx_dir, fn), sheet);
        for (let x = 0; x < rows.length; x++) {
          let rm = rows[x];
          let nat = null;
          for (let nci = 0; nci < nat_cols.length; nci++) {
            let cand = String(rm[nat_cols[nci]] || "").replace(/\u200e/g, "").replace(/\u200f/g, "").replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
            if (cand && this.isValidScript(iso, cand)) {
              nat = cand;
              break;
            }
          }
          if (!nat) continue;
          for (let eci = 0; eci < en_cols.length; eci++) {
            let nk = hu.normKey(String(rm[en_cols[eci]] || "").trim());
            if (nk && out[iso][nk] === undefined) out[iso][nk] = nat;
          }
        }
      }
      let dbf_p = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egy_sec.dbf");
      if (fs.existsSync(dbf_p)) {
        try {
          if (!out.EGY) out.EGY = {};
          let src = await shapefile.openDbf(dbf_p, { encoding: "cp1256" });
          while (true) {
            let rec = await src.read();
            if (rec.done) break;
            let d = rec.value || {};
            let nm = String(d.NAME || "").trim();
            let ar = String(d.ARABIC_NAM || "").replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
            if (nm && ar && this.isValidScript("EGY", ar)) {
              let nk = hu.normKey(nm);
              if (nk && out.EGY[nk] === undefined) out.EGY[nk] = ar;
            }
          }
        } catch (_e) {
          //Skip DBF read issues cleanly
        }
      }
      //Return statement
      return out;
    }

    _loadGeonamesNative () {
      let iso_to_cc = {
        ARE: "AE", ARM: "AM", AZE: "AZ", BHR: "BH", CYP: "CY",
        DZA: "DZ", EGY: "EG", ESH: "EH", GEO: "GE", IRN: "IR",
        IRQ: "IQ", ISR: "IL", JOR: "JO", KWT: "KW", LBN: "LB",
        LBY: "LY", MAR: "MA", OMN: "OM", PSE: "PS", QAT: "QA",
        SAU: "SA", SYR: "SY", TUN: "TN", TUR: "TR", YEM: "YE"
      };
      let pts_by_iso = {};
      let names_by_iso = {};
      let adm2_names_by_iso = {};
      let valid_fc = new Set(["ADM1", "ADM2", "ADM3", "PPLA", "PPLA2", "PPLC", "PPL"]);
      let pt_fc = new Set(["ADM1", "ADM2", "ADM3", "PPLA2", "PPLA", "PPLC"]);
      let fc_rank = { ADM1: 5, ADM2: 0, ADM3: 1, PPLA: 3, PPLA2: 2, PPLC: 4 };

      for (let [iso, cc] of Object.entries(iso_to_cc)) {
        let zp = path.join(hu.HB_CC, `geonames_${cc}.zip`);
        if (!fs.existsSync(zp)) continue;
        let zf = lib.openZip(zp);
        let ent = zf.getEntries().find(function (e) {
          return !e.isDirectory && e.entryName.endsWith(".txt") && !e.entryName.toLowerCase().includes("readme");
        });
        if (!ent) continue;
        if (!pts_by_iso[iso]) pts_by_iso[iso] = [];
        if (!names_by_iso[iso]) names_by_iso[iso] = {};
        if (!adm2_names_by_iso[iso]) adm2_names_by_iso[iso] = {};

        let lines = ent.getData().toString("utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          let cols = lines[i].split("\t");
          if (cols.length < 15) continue;
          let fc = cols[7];
          if (!valid_fc.has(fc)) continue;
          let lat = parseFloat(cols[4]);
          let lon = parseFloat(cols[5]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          let lat_nm = cols[2] || cols[1];
          let alts = cols[3].split(",").map(function (a) { return a.trim(); }).filter(Boolean);
          if (cols[1]) alts.push(cols[1].trim());
          let nat = null;
          for (let x = 0; x < alts.length; x++) {
            if (this.isValidScript(iso, alts[x])) {
              nat = alts[x].replace(/\xa0/g, " ").replace(/\s+/g, " ").trim();
              break;
            }
          }
          let nk = hu.normKey(lat_nm);
          if (pt_fc.has(fc)) pts_by_iso[iso].push([fc, lat_nm, nat, lon, lat]);
          if (nat && nk) {
            if (fc === "ADM1" || names_by_iso[iso][nk] === undefined) names_by_iso[iso][nk] = nat;
            if (fc === "ADM2" || fc === "ADM3") {
              if (fc === "ADM2" || adm2_names_by_iso[iso][nk] === undefined) adm2_names_by_iso[iso][nk] = nat;
            }
          }
        }
        pts_by_iso[iso].sort(function (a, b) {
          return (fc_rank[a[0]] !== undefined ? fc_rank[a[0]] : 9) - (fc_rank[b[0]] !== undefined ? fc_rank[b[0]] : 9);
        });
      }
      //Return statement
      return { adm2_names_by_iso: adm2_names_by_iso, names_by_iso: names_by_iso, pts_by_iso: pts_by_iso };
    }

    /**
     * Returns authentic native-script endonym for a modern ADM1 division.
     * @alias EndonymResolver.resolveModernAdm1
     */
    resolveModernAdm1 (arg0_iso, arg1_name, arg2_extra_native) {
      let iso = String(arg0_iso);
      let nm = String(arg1_name).trim();
      if (iso === "TUR") return EndonymResolver.cleanEndoWs(`${nm} İli`);
      if (this.adm1_exact[iso] && this.adm1_exact[iso][nm] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.adm1_exact[iso][nm]);
      }
      let nk = hu.normKey(nm);
      if (this.adm1_norm[iso] && this.adm1_norm[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.adm1_norm[iso][nk]);
      }
      if (arg2_extra_native && this.isValidScript(iso, arg2_extra_native)) {
        return EndonymResolver.cleanEndoWs(arg2_extra_native);
      }
      if (this.citypop_map[iso] && this.citypop_map[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.citypop_map[iso][nk]);
      }
      if (this.geonames_names[iso] && this.geonames_names[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.geonames_names[iso][nk]);
      }
      //Return statement
      return nm;
    }

    /**
     * Returns authentic native-script endonym for a modern ADM2 division.
     * @alias EndonymResolver.resolveModernAdm2
     */
    resolveModernAdm2 (arg0_iso, arg1_name, arg2_geom, arg3_extra_native) {
      let iso = String(arg0_iso);
      let nm = String(arg1_name).trim();
      let geom = arg2_geom || null;
      let extra = arg3_extra_native || null;

      if (iso === "TUR") {
        let nm_cl = nm.replace(/\s+İl[çc]esi?$/i, "").trim().replace(/\s+District\b/i, "").trim();
        let m_par = nm_cl.match(/^(.*?)\s*\(([^)]+)\)$/);
        if (m_par) return EndonymResolver.cleanEndoWs(`${m_par[1].trim()} İlçesi (${m_par[2].trim()})`);
        //Return statement
        return EndonymResolver.cleanEndoWs(`${nm_cl} İlçesi`);
      }
      if (this.adm2_exact[iso] && this.adm2_exact[iso][nm] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.adm2_exact[iso][nm]);
      }
      let nk = hu.normKey(nm);
      if (this.adm2_norm[iso] && this.adm2_norm[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.adm2_norm[iso][nk]);
      }

      let m_par = nm.match(/^(.*?)\s*\(([^)]+)\)$/);
      if (m_par && iso !== "AZE") {
        let base_nm = m_par[1].trim();
        let par_nm = m_par[2].trim();
        let base_endo = this.resolveModernAdm2(iso, base_nm, geom, extra);
        if (iso === "EGY" && (par_nm === "Qism" || par_nm === "Markaz")) {
          let bare = base_endo.replace(/^(?:قسم|مركز)\s+/, "").trim();
          let pref = (par_nm === "Qism") ? "قسم" : "مركز";
          //Return statement
          return this.isValidScript("EGY", bare) ? EndonymResolver.cleanEndoWs(`${pref} ${bare}`) : base_endo;
        }
        let par_endo = this.resolveModernAdm1(iso, par_nm);
        if (par_endo && par_endo !== par_nm && this.isValidScript(iso, par_endo) && !base_endo.includes(par_endo)) {
          //Return statement
          return EndonymResolver.cleanEndoWs(`${base_endo} (${par_endo})`);
        }
        //Return statement
        return base_endo;
      }

      if (iso === "AZE") {
        let az_clean = nm.replace(/\s*\(Nagorno-Karabakh\)$/, "").trim();
        if (az_clean.endsWith(" City")) az_clean = az_clean.slice(0, -5).trim();
        //Return statement
        return EndonymResolver.cleanEndoWs(az_clean);
      }
      if (extra && this.isValidScript(iso, extra)) {
        let ext = EndonymResolver.cleanEndoWs(extra);
        if (!(iso === "ARE" && ext === "عجمان" && nm !== "Ajman")) return ext;
      }
      if (this.hdx_adm2_map[iso] && this.hdx_adm2_map[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.hdx_adm2_map[iso][nk]);
      }
      if (this.geonames_adm2_names[iso] && this.geonames_adm2_names[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.geonames_adm2_names[iso][nk]);
      }
      if (this.citypop_map[iso] && this.citypop_map[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.citypop_map[iso][nk]);
      }
      if (this.geonames_names[iso] && this.geonames_names[iso][nk] !== undefined) {
        return EndonymResolver.cleanEndoWs(this.geonames_names[iso][nk]);
      }
      if (iso === "MAR") {
        let nm_strip = nm.replace(/^(?:Province|Prefecture|Préfecture)\s+(?:d[e']\s*)?/i, "").trim();
        let nk_m = hu.normKey(nm_strip);
        if (this.adm2_exact[iso] && this.adm2_exact[iso][nm_strip] !== undefined) {
          return EndonymResolver.cleanEndoWs(this.adm2_exact[iso][nm_strip]);
        }
        if (this.adm2_norm[iso] && this.adm2_norm[iso][nk_m] !== undefined) {
          return EndonymResolver.cleanEndoWs(this.adm2_norm[iso][nk_m]);
        }
        if (this.geonames_adm2_names[iso] && this.geonames_adm2_names[iso][nk_m] !== undefined) {
          return EndonymResolver.cleanEndoWs(this.geonames_adm2_names[iso][nk_m]);
        }
        if (this.citypop_map[iso] && this.citypop_map[iso][nk_m] !== undefined) {
          return EndonymResolver.cleanEndoWs(this.citypop_map[iso][nk_m]);
        }
      }
      if (geom && this.geonames_pts[iso] && nk) {
        let best_nat = null;
        let best_score = 0.0;
        let pts_list = this.geonames_pts[iso];
        for (let i = 0; i < pts_list.length; i++) {
          let [fc, lat_nm, nat, lon, lat] = pts_list[i];
          if ((fc !== "ADM2" && fc !== "ADM3") || !nat) continue;
          let ln_k = hu.normKey(lat_nm);
          if (!ln_k || ln_k.length < 3) continue;
          if (lib.pointInGeojson(lon, lat, geom)) {
            let score = hu.seqMatchRatio(nk, ln_k);
            let same_lead = (nk.slice(0, 2) === ln_k.slice(0, 2)) || nk.includes(ln_k) || ln_k.includes(nk);
            if (score >= 0.72 && same_lead && score > best_score) {
              best_score = score;
              best_nat = nat;
            }
          }
        }
        if (best_nat) return EndonymResolver.cleanEndoWs(best_nat);
      }
      if (iso === "CYP") return EndonymResolver.cleanEndoWs(`Κοινότητα ${nm}`);

      //Return statement
      return nm;
    }

    /**
     * Looks up curated historical endonym from `handbook_metadata.json5`.
     * @alias EndonymResolver.resolveHistorical
     */
    resolveHistorical (arg0_table, arg1_name, arg2_fallback) {
      let tbl = this.hist_maps[arg0_table] || {};
      if (tbl[arg1_name] !== undefined) return tbl[arg1_name];
      let nk = hu.normKey(arg1_name);
      for (let [k, v] of Object.entries(tbl)) {
        if (hu.normKey(k) === nk) return v;
      }
      //Return statement
      return (arg2_fallback !== undefined && arg2_fallback !== null) ? arg2_fallback : arg1_name;
    }
  }

  let handbook_endonyms = {
    EndonymResolver: EndonymResolver
  };

  if (typeof global !== "undefined") global.handbook_endonyms = handbook_endonyms;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_endonyms;
}
