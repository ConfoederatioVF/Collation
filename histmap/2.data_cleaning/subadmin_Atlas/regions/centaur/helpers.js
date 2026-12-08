//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");

//Initialise constants
let BC_LEAP_YEARS = new Set([-45, -42, -39, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9]);
let CENTAUR_RAW = path.join(lib.SVEA_ROOT, "histmap/1.data_raw/population_regional/CENTAUR");
let GIS_CACHE = path.join(CENTAUR_RAW, "_shared/gis");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/regions/centaur_metadata.json5");
let MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
let RAW_CC = path.join(CENTAUR_RAW, "_shared/censuses/counties/raw_sources");
let RAW_SH = path.join(CENTAUR_RAW, "_shared/subadmin/raw_sources");
let TS_2026_END = lib.ts(2026, 1, 2);

let _coastline_cache = null;

//Initialise functions
{
  let isLeapYear = function (arg0_year) {
    let year = Math.trunc(arg0_year);
    if (BC_LEAP_YEARS.has(year)) return true;
    //Return statement
    return ((year%4 === 0) && (year%100 !== 0)) || ((year%400 === 0) && year !== 4);
  };

  /**
   * Parses an OHM `start_date`/`end_date` string into a UF timestamp.
   * @alias centaur.helpers.parseOhmDate
   *
   * @param {string|null} arg0_str
   * @param {boolean} [arg1_is_end=false]
   *
   * @returns {number|null}
   */
  let parseOhmDate = function (arg0_str, arg1_is_end) {
    let is_end = Boolean(arg1_is_end);
    if (arg0_str === undefined || arg0_str === null) return is_end ? TS_2026_END : null;
    let s = String(arg0_str).trim();
    if (!s || ["none", "null", "nan"].includes(s.toLowerCase())) return is_end ? TS_2026_END : null;
    let parsed = lib.uf_time.parseDateStr(s, 1, 1);
    if (!parsed) return is_end ? TS_2026_END : null;
    let [y, m, d] = parsed;
    let leap = isLeapYear(y);
    let max_d = (m === 2 && leap) ? 29 : MONTH_DAYS[m - 1];
    d = Math.min(d, max_d);
    //Return statement
    return lib.ts(y, m, d);
  };

  /**
   * Formats uppercase AtlasHCB county/parish/district names into clean Title Case.
   * @alias centaur.helpers.normTitleUs
   *
   * @param {string} arg0_name
   * @param {string} arg1_cnty_type
   * @param {string} arg2_st_name
   * @param {string} [arg3_change=""]
   *
   * @returns {string}
   */
  let normTitleUs = function (arg0_name, arg1_cnty_type, arg2_st_name, arg3_change) {
    let raw = String(arg0_name || "").trim();
    let ct = String(arg1_cnty_type || "County").trim();
    let chg = String(arg3_change || "").trim();
    let up = raw.toUpperCase();

    if (/\bNCA\b/.test(up)) {
      let m_num = /\bNCA\s*(\d+)/.exec(up);
      let sfx = m_num ? ` ${m_num[1]}` : "";
      //Return statement
      return `Unorganized Area${sfx} (${arg2_st_name})`;
    }

    let is_ic = /\((?:[^)]*\bIC\b[^)]*)\)/.test(up);
    let clean = raw.replace(/\s*\((?:IC|ORIG\.?|EXT|IC,\s*EXT|IC,\s*ORIG\.?|ORIG\.?,\s*EXT|GA\.?,\s*EXT)\)\s*/gi, " ").trim();

    let capWord = function (arg0_w) {
      return arg0_w ? (arg0_w.slice(0, 1).toUpperCase() + arg0_w.slice(1)) : "";
    };
    let tcTok = function (arg0_tok, arg1_is_first) {
      if ((arg0_tok === "of" || arg0_tok === "and" || arg0_tok === "the" || arg0_tok === "de" || arg0_tok === "la" || arg0_tok === "du" || arg0_tok === "des") && !arg1_is_first) {
        return arg0_tok;
      }
      if (arg0_tok.startsWith("mc") && arg0_tok.length > 2) return `Mc${capWord(arg0_tok.slice(2))}`;
      if (arg0_tok.includes("'")) return arg0_tok.split("'").map(capWord).join("'");
      if (arg0_tok.includes(".")) return arg0_tok.split(".").map(function (p) { return p ? capWord(p) : ""; }).join(".");
      return capWord(arg0_tok);
    };

    let words = clean.toLowerCase().split(/\s+/).filter(Boolean);
    let titled = [];
    for (let i = 0; i < words.length; i++) {
      let w = words[i];
      if (w.includes("-")) {
        let subs = w.split("-");
        let mapped = [];
        for (let x = 0; x < subs.length; x++) mapped.push(tcTok(subs[x], i === 0 && x === 0));
        titled.push(mapped.join("-"));
      } else {
        titled.push(tcTok(w, i === 0));
      }
    }

    let base = titled.join(" ");
    base = base.split("St ").join("St. ").split("Ste ").join("Ste. ");
    base = base.replace(/\bFt\.\s*/gi, "Fort ");
    base = base.replace(/\bW\.\s+Augusta\b/gi, "West Augusta");
    base = base.replace(/\bSt\.\s+George-Dor\b/gi, "St. George-Dorchester");
    base = base.replace(/\bPrince George-Win\b/gi, "Prince George Winyah");
    base = base.replace(/\bSt\.\s+James-Goose\b/gi, "St. James-Goose Creek");
    base = base.replace(/\bSt\.\s+Thomas-Dennis\b/gi, "St. Thomas-St. Denis");
    base = base.replace(/\bJud\.\s*Dist\./gi, "Judicial District");
    base = base.replace(/\bMil\s+Res$/gi, "Military Reserve");
    base = base.replace(/\s+P\.$/gi, " Parish");
    base = base.replace(/\bPrec\./gi, "Precinct");
    base = base.replace(/\bProvidence Pl\./gi, "Providence Plantations");
    base = base.replace(/\bNew Pur\./gi, "New Purchase");
    base = base.replace(/\bColonial Hts\./gi, "Colonial Heights");
    base = base.replace(/\bN\.\s+Div\.\s+Liberty\s*\(Jc\)/gi, "North Division of Liberty Judicial County");
    base = base.replace(/\(\s*Jud\.\s*Co\.\s*\)/gi, "Judicial County");
    base = base.replace(/\(\s*Jc\s*\)/gi, "Judicial County");
    base = base.replace(/\(\s*Ind\.\s*Terr\.\s*\)/gi, "(Indian Territory)");
    base = base.replace(/\(\s*Ks\.\s*Terr\.?\s*\)/gi, "(Kansas Territory)");
    base = base.replace(/\(\s*N\.W\.\s*Terr\.\s*\)/gi, "(Northwest Territory)");
    base = base.replace(/\(\s*Dk\.?\s*Ter\.?\s*\)/gi, "(Dakota Territory)");
    base = base.replace(/\(\s*Dak\.?\s*Terr\.?\s*\)/gi, "(Dakota Territory)");
    base = base.replace(/\(\s*Ut\.?\s*Ter\.?(?:,\s*Ext\.?)?\s*\)/gi, "(Utah Territory)");
    base = base.replace(/\(\s*2nd,\s*Ext\.?\s*\)/gi, "(2nd)");
    base = base.replace(/\bGreat Salt Lake\s*\(W\)/gi, "Great Salt Lake Waters");
    base = base.replace(/\bYellowstone Np\s*\(Pt\)/gi, "Yellowstone National Park (Part)");
    base = base.replace(/\bOrleans Terr\.\s*Disp\./gi, "Orleans Territory Disputed");
    base = base.replace(/\bTerr\./gi, "Territory");
    base = base.replace(/\bDist$/gi, "District");
    base = base.replace(/\bSec\.\s+the\s+1st\b/gi, "Section 1");
    base = base.replace(/\bSec\.\s+the\s+2nd\b/gi, "Section 2");
    base = base.replace(/\bSec\.\s+the\s+3rd\b/gi, "Section 3");
    base = base.replace(/\bSec\.\s+the\s+4th\b/gi, "Section 4");
    base = base.replace(/\bSec\.\s+the\s+5th\b/gi, "Section 5");
    base = base.replace(/Lynn Canal-I\.S\./gi, "Lynn Canal-Icy Strait");
    base = base.replace(/Lynn Canal-Icy Straits\b/gi, "Lynn Canal-Icy Strait");
    base = base.replace(/Palmer-W\.-T\./gi, "Palmer-Wasilla-Talkeetna");
    base = base.replace(/Prince of Wales-O\.K\./gi, "Prince of Wales-Outer Ketchikan");
    base = base.replace(/Skagway-H\.-A\./gi, "Skagway-Hoonah-Angoon");
    base = base.replace(/Skagway-Y\.-A\./gi, "Skagway-Yakutat-Angoon");
    base = base.replace(/Valdez-C\.-W\./gi, "Valdez-Chitina-Whittier");
    base = base.replace(/'S\b/g, "'s");
    base = base.replace(/\s+-\s+E$/g, " East");
    base = base.replace(/\s+-\s+W$/g, " West");
    base = base.replace(/\s+-\s+N$/g, " North");
    base = base.replace(/\s+-\s+S$/g, " South");
    base = base.replace(/\s+/g, " ").trim();

    if (is_ic) return `${base} (Independent City)`;
    let low = base.toLowerCase();
    if (arg2_st_name === "District of Columbia") {
      if (low === "district of columbia") return "District of Columbia";
      if (low.endsWith(" - dc part") || low.endsWith(" dc")) {
        let core = base.replace(/(?:\s+-\s+dc\s+part|\s+dc)$/i, "").trim();
        return `${core} County (DC Part)`;
      }
    }
    if (arg2_st_name === "Alaska") {
      if (low.endsWith(" dist.")) return `${base.slice(0, -1)}rict`;
      if (low.endsWith(" district") || low.endsWith(" borough")) return base;
      let chg_parts = chg.split(".");
      let chg_head = (chg.includes("census.") && chg_parts.length > 1) ? chg_parts[1] : chg;
      if (chg_head.includes("Municipality of ")) return `${base} Municipality`;
      if (chg_head.includes("City and Borough of ")) return `${base} City and Borough`;
      if (chg_head.includes(" Borough served as")) return `${base} Borough`;
      if (chg_head.includes(" Census Area served as")) return `${base} Census Area`;
      if (chg_head.includes(" Census Division served as")) return `${base} Census Division`;
      if (chg_head.includes("Election District")) return `${base} Election District`;
      return `${base} Census Area`;
    }
    if ((low === "charles city" || low === "james city") && ct === "County") return `${base} County`;

    let end_tokens = [
      " county", " parish", " dist.", " district", " borough", " census area", " area",
      " res.", " reserve", " city", " nation", " precinct", " territory", " province",
      " disputed", " plantations", " purchase", " judicial county", " waters",
      " (part)", " precinct (2nd)", " county (2nd)", " (indian territory)",
      " (kansas territory)", " (northwest territory)", " (dakota territory)", " (utah territory)",
      " section 1", " section 2", " section 3", " section 4", " section 5",
      "galveston island", "mare island", "mckissick island"
    ];
    if (end_tokens.some(function (s) { return low.endsWith(s); }) || low.startsWith("section ")) {
      if (low.endsWith(" dist.")) return `${base.slice(0, -1)}rict`;
      if (low.endsWith(" res.")) return `${base.slice(0, -1)}erve`;
      if (low.endsWith(" county (2nd)")) return base;
      if (low.endsWith(" (2nd)")) return `${base.slice(0, -6).trim()} County (2nd)`;
      return base;
    }
    if (ct === "Parish") return `${base} Parish`;
    if (ct === "District") return `${base} District`;
    if (arg2_st_name === "District of Columbia" && base === "District of Columbia") return "District of Columbia";
    //Return statement
    return `${base} County`;
  };

  /**
   * Repairs legacy encoding/OCR glitches, typos, ALL-CAPS, truncations, and bilingual separators in Canadian CD names.
   * @alias centaur.helpers.cleanCaName
   *
   * @param {string} arg0_name
   * @param {Object} arg1_tables
   *
   * @returns {string}
   */
  let cleanCaName = function (arg0_name, arg1_tables) {
    let tables = arg1_tables || {};
    let s = String(arg0_name || "").trim().replace(/’/g, "'").replace(/‘/g, "'");
    if (!s) return "";
    let exact_fixes = tables.exact_fixes || {};
    if (exact_fixes[s] !== undefined) return exact_fixes[s];
    let direct_fixes = tables.direct_fixes || {};
    if (direct_fixes[s] !== undefined) return direct_fixes[s];
    for (let [k, v] of Object.entries(direct_fixes)) {
      if (s.includes(k) && !s.includes(v)) s = s.split(k).join(v);
    }

    if (s === s.toUpperCase() && /[A-Z]/.test(s) && s.length > 3) {
      s = s.toLowerCase().split(/\s+/).filter(Boolean).map(function (w) {
        return w.slice(0, 1).toUpperCase() + w.slice(1);
      }).join(" ");
    }

    s = s.replace(/\(\s*(North|South|East|West|City|County)\.?\s*[—\-]+\s*[^)]+\)/g, "$1");
    s = s.replace(/\(\s*Eastern Division\s*-\s*Est\s*\)/g, "(Eastern Division)");
    s = s.replace(/\s*\.\s*(North|South|East|West|City)\b/g, ", $1");

    if (s.includes("?")) s = s.split("?")[0].trim();
    if (s.includes("—")) {
      let pieces = s.split(",").map(function (p) { return p.split("—")[0].trim(); }).filter(Boolean);
      s = pieces.join(", ");
    }
    s = s.replace(/,?\s*(City|County|Town|District)\s*-\s*(?:Cité|Comté|Ville|District)\b/g, " $1");
    s = s.replace(/,\s+(City|County)\b/g, " $1");
    s = s.replace(/\bOttawa City Pt\b/g, "Ottawa City Part");
    s = s.replace(/\bRegional Munic\b/g, "Regional Municipality");
    s = s.replace(/\b(North|South|East|West)\s+or\s+(East|West)\s*-\s*[^,]+/g, "$1 or $2");
    s = s.replace(/\b(North|South|East|West)\s*-\s*(?:Nord|Sud|Est|Ouest)\b/g, "$1");
    s = s.replace(/\bW-O\b/g, "West");
    s = s.replace(/,\s*(North|South|East|West)$/g, " $1");
    s = s.replace(/,\s+/g, ", ");

    if (s === "Halifax, City & Co" || s === "Halifax City & Co" || s === "Halifax City and Co") s = "Halifax City and County";
    else if (s === "St. John, City & Co" || s === "St. John City & Co" || s === "St. John City and Co") s = "St. John City and County";
    else if (s.includes("Montréal & Jésus Islands")) s = "Montréal and Jésus Islands";
    else if (s === "Jésus Island - Île (M.A.U.)") s = "Jésus Island";
    else if (s === "Montréal Island - Île (M.A.)") s = "Montréal Island";
    else if (s.startsWith("Unorganized Territories")) s = "Unorganized Territories";
    else if (s.startsWith("Unorganized parts")) s = "Unorganized Parts";
    else if (s.startsWith("Unorganized Districts - Abitibi")) s = "Unorganized Districts of Abitibi, Ashuanipi, and Mistassini";

    s = s.split(" & ").join(" and ").split(" And ").join(" and ").split("--").join("-");
    s = s.replace(/\(\s*Centre\.\s*\)/g, "Centre");
    s = s.replace(/\bReg\.\s*Dist(?:rict)?\b/g, "Regional District");
    s = s.replace(/\bReg\.\s*Dis\b/g, "Regional District");
    s = s.replace(/\s+-\s+/g, "-");
    s = s.replace(/,\s+(Centre|East|West|North|South)\b/g, " $1");

    s = s.replace(/\s+/g, " ").replace(/^[ ,.]+|[ ,.]+$/g, "");
    let dir_map = { E: "East", N: "North", S: "South", W: "West" };
    s = s.replace(/\s+([NSEW])$/, function (arg0_m, arg1_d) { return ` ${dir_map[arg1_d]}`; });

    s = s.replace(/\b([DL])'([a-zà-ÿ])/g, function (arg0_m, arg1_p, arg2_c) { return `${arg1_p}'${arg2_c.toUpperCase()}`; });
    s = s.replace(/-(De|Du|Des|La|Le|Et)-/g, function (arg0_m, arg1_p) { return `-${arg1_p.toLowerCase()}-`; });
    s = s.replace(/-(De|Du|Des|La|Le|Et)-([A-ZÀ-ÿ])/g, function (arg0_m, arg1_p, arg2_c) { return `-${arg1_p.toLowerCase()}-${arg2_c}`; });
    s = s.replace(/-([DL])'([A-ZÀ-ÿ])/g, function (arg0_m, arg1_p, arg2_c) { return `-${arg1_p.toLowerCase()}'${arg2_c}`; });
    s = s.split("-d'En-").join("-d'en-").split("-D'En-").join("-d'en-").split("-D'en-").join("-d'en-");
    s = s.split("Urbaine De ").join("Urbaine-de-").split("Communaute Urbaine-").join("Communaute-Urbaine-");
    s = s.split("Cote-Nord-Du-").join("Côte-Nord-du-").split("Le Golfe-Du-").join("Le Golfe-du-");
    s = s.replace(/\s+/g, " ").replace(/^[ ,.]+|[ ,.]+$/g, "");
    //Return statement
    return s;
  };

  /**
   * Restores missing French diacritics on Quebec place names.
   * @alias centaur.helpers.restoreQcDiacritics
   *
   * @param {string} arg0_name
   *
   * @returns {string}
   */
  let restoreQcDiacritics = function (arg0_name) {
    let out = String(arg0_name || "").trim();
    let pairs = [
      [/\bGaspe\b/g, "Gaspé"], [/\bGaspesie\b/g, "Gaspésie"], [/\bLevis\b/g, "Lévis"],
      [/\bMegantic\b/g, "Mégantic"], [/\bBeaupre\b/g, "Beaupré"], [/\bTemiscouata\b/g, "Témiscouata"],
      [/\bTemiscamingue\b/g, "Témiscamingue"], [/\bChateauguay\b/g, "Châteauguay"], [/\bVercheres\b/g, "Verchères"],
      [/\bCote\b/g, "Côte"], [/\bIle\b/gi, "Île"], [/\bIles\b/gi, "Îles"],
      [/\bChaudiere\b/g, "Chaudière"], [/\bVallee\b/g, "Vallée"], [/\bMatapedia\b/g, "Matapédia"],
      [/\bBecancour\b/g, "Bécancour"], [/\bMekinac\b/g, "Mékinac"], [/\bMaskinonge\b/g, "Maskinongé"],
      [/\bLotbiniere\b/g, "Lotbinière"], [/\bRiviere\b/g, "Rivière"], [/\bCommunaute\b/g, "Communauté"],
      [/\bRegion\b/g, "Région"], [/\bTherese\b/g, "Thérèse"], [/\bFrancois\b/g, "François"],
      [/\bMemphremagog\b/g, "Memphrémagog"], [/\bErable\b/g, "Érable"], [/\bPrevost\b/g, "Prévost"],
      [/\bJesus\b/g, "Jésus"]
    ];
    for (let i = 0; i < pairs.length; i++) out = out.replace(pairs[i][0], pairs[i][1]);
    //Return statement
    return out;
  };

  /**
   * Returns clean English display name for Canadian CDs while keeping official modern Quebec MRC names.
   * @alias centaur.helpers.caEnglishName
   */
  let caEnglishName = function (arg0_name, arg1_pr, arg2_yr) {
    let nm = String(arg0_name || "").trim();
    if (arg1_pr !== "QC" && arg1_pr !== "24") return nm;
    let nm_en = nm;
    if (nm_en === "Communauté-Urbaine-de-Québec" || nm_en === "Communaute-Urbaine-de-Quebec" || nm_en === "Communaute Urbaine de Quebec") {
      return "Quebec Urban Community";
    }
    if (nm_en === "Communauté-Urbaine-de-Montréal" || nm_en === "Communaute-Urbaine-de-Montreal" || nm_en === "Communaute Urbaine de Montreal") {
      return "Montreal Urban Community";
    }
    if (nm_en === "Communauté-Urbaine-de-l'Outaouais" || nm_en === "Communaute-Urbaine-de-l'Outaouais" || nm_en === "Communaute Urbaine de l'Outaouais") {
      return "Outaouais Urban Community";
    }
    if (arg2_yr < 1981) {
      nm_en = nm_en.replace(/^Québec\b/g, "Quebec");
      nm_en = nm_en.replace(/\bMontréal\b/g, "Montreal");
      nm_en = nm_en.replace(/\((Comté)\)/g, "County");
      nm_en = nm_en.replace(/\((Ville)\)/g, "City");
      nm_en = nm_en.replace(/(\s|-)Est$/g, "$1East");
      nm_en = nm_en.replace(/(\s|-)Ouest$/g, "$1West");
      nm_en = nm_en.replace(/(\s|-)Nord$/g, "$1North");
      nm_en = nm_en.replace(/(\s|-)Sud$/g, "$1South");
    }
    //Return statement
    return nm_en.replace(/\s+/g, " ").trim();
  };

  /**
   * Applies authentic French orthography/diacritics for Quebec Census Divisions.
   * @alias centaur.helpers.qcEndonym
   */
  let qcEndonym = function (arg0_name, arg1_fixes) {
    let nm = String(arg0_name || "").trim();
    let fixes = arg1_fixes || {};
    if (fixes[nm] !== undefined) return fixes[nm];
    let out = restoreQcDiacritics(nm);
    for (let [k, v] of Object.entries(fixes)) {
      if (out.toLowerCase() === k.toLowerCase()) return v;
    }
    out = out.replace(/\bQuebec\b/g, "Québec");
    out = out.replace(/\bMontreal\b/g, "Montréal");
    out = out.replace(/\bCommunaute[- ]Urbaine[- ]de\b/g, "Communauté-Urbaine-de");
    out = out.replace(/\bL'([a-z])/g, function (m, c) { return `L'${c.toUpperCase()}`; });
    out = out.replace(/\bD'([a-z])/g, function (m, c) { return `D'${c.toUpperCase()}`; });
    out = out.replace(/\bSt\.\s+/g, "Saint-");
    out = out.replace(/\bSte\.\s+/g, "Sainte-");
    out = out.split("Saint-Jean and Iberville").join("Saint-Jean et Iberville").split(" and ").join(" et ");
    out = out.replace(/\bGreater Sudbury\b/g, "Grand Sudbury");
    out = out.replace(/^Québec City$/g, "Ville de Québec");
    out = out.replace(/^Montréal City$/g, "Ville de Montréal");
    out = out.replace(/^Québec \(?County\)?$/g, "Comté de Québec");
    out = out.replace(/^Québec \(Comté\)$/g, "Comté de Québec");
    out = out.replace(/^Lévis \(Comté\)$/g, "Comté de Lévis");
    out = out.replace(/^Lévis \(Ville\)$/g, "Ville de Lévis");
    out = out.replace(/^Lévis \(?County\)?$/g, "Comté de Lévis");
    out = out.replace(/^Lévis \(?City\)?$/g, "Ville de Lévis");
    out = out.replace(/^Ottawa County$/g, "Comté d'Ottawa");
    out = out.replace(/^City of Québec$/g, "Ville de Québec");
    out = out.replace(/^City of Montréal$/g, "Ville de Montréal");
    out = out.replace(/^City of Three Rivers$/g, "Trois-Rivières");
    out = out.replace(/^Town of Sherbrooke$/g, "Ville de Sherbrooke");
    out = out.replace(/^Montréal et Jésus Islands$/g, "Îles de Montréal et Jésus");
    let qc_dir = { Centre: "Centre", East: "Est", West: "Ouest" };
    out = out.replace(/^Québec,?\s+(Centre|East|West)(?:\s+City)?$/, function (m, d) { return `Québec (${qc_dir[d]})`; });
    out = out.replace(/^Montréal,\s+(.+?)(?:\s+City)?$/, function (m, sub) {
      return `Montréal (${sub.split("St. ").join("Saint-").split("Ste. ").join("Sainte-")})`;
    });
    out = out.replace(/^Unorganized Districts of Abitibi.*$/, "Territoires non organisés d'Abitibi, Ashuanipi et Mistassini");
    out = out.replace(/\s+East$/g, " Est").replace(/\s+West$/g, " Ouest").replace(/\s+North$/g, " Nord").replace(/\s+South$/g, " Sud");
    //Return statement
    return out;
  };

  /**
   * Simplifies, prunes Arctic micro-skerries in mega-MultiPolygons, and repairs a GeoJSON geometry.
   * @alias centaur.helpers.fastPrepGeom
   */
  let fastPrepGeom = async function (arg0_geom, arg1_tol) {
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;

    let total_area = await lib.GeosFramework.area(g);
    if (g.type === "MultiPolygon" && g.coordinates.length > 50 && total_area > 0.5) {
      let kept = [];
      let kept_area = 0.0;
      for (let i = 0; i < g.coordinates.length; i++) {
        let pg = { coordinates: g.coordinates[i], type: "Polygon" };
        let pa = await lib.GeosFramework.area(pg);
        if (pa >= 3e-4) { kept.push(g.coordinates[i]); kept_area += pa; }
      }
      if (kept.length > 0 && kept_area >= 0.995*total_area) {
        g = (kept.length > 1) ? { coordinates: kept, type: "MultiPolygon" } : { coordinates: kept[0], type: "Polygon" };
        total_area = kept_area;
      }
    }

    let tol = (arg1_tol !== undefined) ? arg1_tol : 0.0008;
    if (tol && tol > 0 && total_area > 1e-6) {
      let km2_g = await lib.approxKm2(g);
      let c_g = await lib.GeosFramework.centroid(g);
      let lat_c = c_g ? Math.abs(c_g[1]) : 0.0;
      if (km2_g < 500.0) tol = Math.min(tol, 0.0004);
      else if (km2_g > 100000.0 && lat_c > 74.0) tol = Math.max(tol, 0.0016);
      else if (km2_g > 100000.0 && lat_c > 62.0) tol = Math.max(tol, 0.004);
      else if (km2_g > 25000.0 && lat_c > 58.0) tol = Math.max(tol, 0.0025);
      let g_s = await lib.GeosFramework.simplify(g, tol, true);
      if (g_s) {
        let g_rep = await lib.repairGeom(g_s);
        if (g_rep) g = g_rep;
      }
    }
    if (!g || (await lib.GeosFramework.area(g)) < 1e-8) return null;
    //Return statement
    return g;
  };

  /**
   * Merges consecutive intervals whose geometry and metadata did not materially change.
   * @alias centaur.helpers.collapseIntervals
   */
  let collapseIntervals = async function (arg0_intervals) {
    if (!arg0_intervals || arg0_intervals.length === 0) return [];
    let ivs = arg0_intervals.slice().sort(function (a, b) { return Math.trunc(a.t_start) - Math.trunc(b.t_start); });
    let out = [Object.assign({}, ivs[0])];
    for (let i = 1; i < ivs.length; i++) {
      let iv = ivs[i];
      let prev = out[out.length - 1];
      let same_meta = (
        prev.name === iv.name
        && prev.endonym === iv.endonym
        && Math.trunc(prev.adm_level) === Math.trunc(iv.adm_level)
        && prev.source === iv.source
        && prev.state_id_override === iv.state_id_override
        && Math.trunc(iv.t_start) <= Math.trunc(prev.t_end) + 30*lib.DAY_MINUTES
      );
      if (!same_meta) {
        out.push(Object.assign({}, iv));
        continue;
      }
      let ga = prev.geom;
      let gb = iv.geom;
      let a_ga = await lib.GeosFramework.area(ga);
      let a_gb = await lib.GeosFramework.area(gb);
      let ca = await lib.GeosFramework.centroid(ga);
      let cb = await lib.GeosFramework.centroid(gb);
      if (
        a_ga > 0 && ca && cb
        && Math.abs(a_ga - a_gb)/a_ga < 0.008
        && Math.abs(ca[0] - cb[0]) < 0.004
        && Math.abs(ca[1] - cb[1]) < 0.004
      ) {
        prev.t_end = Math.max(Math.trunc(prev.t_end), Math.trunc(iv.t_end));
      } else if (await lib.GeosFramework.equalsExact(ga, gb, 0.001)) {
        prev.t_end = Math.max(Math.trunc(prev.t_end), Math.trunc(iv.t_end));
      } else if (!(await lib.sc.isGeomMateriallyChanged(ga, gb))) {
        prev.t_end = Math.max(Math.trunc(prev.t_end), Math.trunc(iv.t_end));
      } else {
        out.push(Object.assign({}, iv));
      }
    }
    //Return statement
    return out;
  };

  /**
   * Polygonises an array of GeoJSON `LineString` geometries via `GEOSPolygonize`.
   * @alias centaur.helpers.polygonizeLines
   */
  let polygonizeLines = async function (arg0_lines) {
    if (!arg0_lines || arg0_lines.length === 0) return [];
    let { geos, helpers } = await lib.GeosFramework.initGeos();
    let ptrs = [];
    let ptr_arr = 0;
    let res_ptr = 0;
    try {
      for (let i = 0; i < arg0_lines.length; i++) {
        let p = helpers.geojsonToGeosGeom(arg0_lines[i], geos);
        if (p) ptrs.push(p);
      }
      if (ptrs.length === 0) return [];
      ptr_arr = geos.Module._malloc(ptrs.length*4);
      for (let i = 0; i < ptrs.length; i++) geos.Module.setValue(ptr_arr + i*4, ptrs[i], "i32");
      res_ptr = geos.GEOSPolygonize(ptr_arr, ptrs.length);
      if (!res_ptr || geos.GEOSisEmpty(res_ptr)) return [];
      let gj = helpers.geosGeomToGeojson(res_ptr, geos);
      if (!gj) return [];
      if (gj.type === "Polygon") return [gj];
      if (gj.type === "GeometryCollection") {
        //Return statement
        return (gj.geometries || []).filter(function (g) { return g && g.type === "Polygon"; });
      }
      //Return statement
      return [];
    } catch (e) {
      //Return statement
      return [];
    } finally {
      if (res_ptr) geos.GEOSGeom_destroy(res_ptr);
      if (ptr_arr) geos.Module._free(ptr_arr);
      for (let i = 0; i < ptrs.length; i++) geos.GEOSGeom_destroy(ptrs[i]);
    }
  };

  /**
   * Loads and polygonises all OHM relations from `ohm_centaur_*.json`.
   * @alias centaur.helpers.loadOhmRelations
   */
  let loadOhmRelations = function () {
    let nodes = {};
    let ways = {};
    let rels = {};
    let fns = ["ohm_centaur_admin4.json", "ohm_centaur_extra.json", "ohm_centaur_extra2.json", "ohm_centaur_extra3.json", "ohm_centaur_extra4.json"];
    for (let i = 0; i < fns.length; i++) {
      let fp = path.join(RAW_SH, fns[i]);
      if (!fs.existsSync(fp)) continue;
      let data = lib.loadJson(fp);
      let els = data.elements || [];
      for (let x = 0; x < els.length; x++) {
        let el = els[x];
        let et = el.type;
        let eid = el.id;
        if (et === "node" && el.lat !== undefined) {
          nodes[eid] = [el.lon, el.lat];
        } else if (et === "way" && el.nodes) {
          ways[eid] = el.nodes;
        } else if (et === "relation") {
          if (!rels[eid]) rels[eid] = { id: eid, members: [], tags: {} };
          if (el.tags) Object.assign(rels[eid].tags, el.tags);
          if (el.members) rels[eid].members = el.members;
        }
      }
    }

    let geom_cache = new Map();
    let polyRel = async function (arg0_rid) {
      if (geom_cache.has(arg0_rid)) return geom_cache.get(arg0_rid);
      let r = rels[arg0_rid];
      if (!r) { geom_cache.set(arg0_rid, null); return null; }
      let outers = [];
      let inners = [];
      let members = r.members || [];
      for (let i = 0; i < members.length; i++) {
        let mem = members[i];
        if (mem.type === "way") {
          let wnodes = ways[mem.ref] || [];
          let pts = [];
          for (let x = 0; x < wnodes.length; x++) {
            if (nodes[wnodes[x]]) pts.push(nodes[wnodes[x]]);
          }
          if (pts.length >= 2) {
            let ls = { coordinates: pts, type: "LineString" };
            if (mem.role === "inner") inners.push(ls);
            else outers.push(ls);
          }
        }
      }
      if (outers.length === 0) { geom_cache.set(arg0_rid, null); return null; }
      let polys = await polygonizeLines(outers);
      if (polys.length === 0) { geom_cache.set(arg0_rid, null); return null; }
      let g = await lib.uGeoms(polys);
      if (g && inners.length > 0) {
        let ip = await polygonizeLines(inners);
        if (ip.length > 0) {
          let iu = await lib.uGeoms(ip);
          if (iu) {
            let diff = await lib.GeosFramework.difference(g, iu);
            g = diff ? await lib.repairGeom(diff) : null;
          }
        }
      }
      geom_cache.set(arg0_rid, g);
      //Return statement
      return g;
    };

    //Return statement
    return { poly_rel: polyRel, rels: rels };
  };

  /**
   * Loads Natural Earth 10m land coastline polygons for GL, CA, US Lower-48, and Alaska (cached).
   * @alias centaur.helpers.loadCoastlineMasks
   */
  let loadCoastlineMasks = async function () {
    if (_coastline_cache !== null) return _coastline_cache;
    let ne0 = lib.loadJson(path.join(GIS_CACHE, "ne_10m_admin_0_countries.geojson"));
    let by_iso = { CA: [], GL: [], US: [] };
    let feats = ne0.features || [];
    for (let i = 0; i < feats.length; i++) {
      let ft = feats[i];
      let iso = (ft.properties || {}).ISO_A2_EH;
      if (iso === "GL" || iso === "CA" || iso === "US") {
        let g = await lib.repairGeom(ft.geometry);
        if (g) by_iso[iso].push(g);
      }
    }
    let gl_land = (by_iso.GL.length > 0) ? await lib.uGeoms(by_iso.GL) : null;
    let ca_land = (by_iso.CA.length > 0) ? await lib.uGeoms(by_iso.CA) : null;
    let us_land = (by_iso.US.length > 0) ? await lib.uGeoms(by_iso.US) : null;
    let us_l48 = us_land ? await lib.clipGeom(us_land, lib.GeosFramework.makeBox(-126.0, 24.0, -65.0, 50.0)) : null;
    let ak_land = null;
    if (us_land) {
      let ak_w = await lib.clipGeom(us_land, lib.GeosFramework.makeBox(-179.9, 50.0, -129.0, 72.0));
      let ak_e = await lib.clipGeom(us_land, lib.GeosFramework.makeBox(170.0, 50.0, 180.0, 60.0));
      ak_land = await lib.uGeoms([ak_w, ak_e].filter(Boolean));
    }
    let ca_us_land = await lib.uGeoms([ca_land, us_l48].filter(Boolean));
    _coastline_cache = {
      ak_land: ak_land,
      ca_land: ca_land,
      ca_us_land: ca_us_land,
      gl_land: gl_land,
      us_l48: us_l48,
      us_land: us_land
    };
    //Return statement
    return _coastline_cache;
  };

  /**
   * Intersects geometry with coastline mask and returns clean normalised polygon or `null`.
   * @alias centaur.helpers.clipNorm
   */
  let clipNorm = async function (arg0_geom, arg1_mask, arg2_simp, arg3_small) {
    if (!arg0_geom) return null;
    let simp = (arg2_simp !== undefined) ? arg2_simp : 0.001;
    let small = (arg3_small !== undefined) ? arg3_small : 0.0005;
    let g = arg1_mask ? await lib.clipGeom(arg0_geom, arg1_mask) : arg0_geom;
    if (!g) return null;
    //Return statement
    return lib.sc.repairAndNormaliseGeom(g, simp, small);
  };

  /**
   * Partitions `arg0_geom` via natural Thiessen/Voronoi cells anchored at `arg1_seeds`.
   * @alias centaur.helpers.voronoiPartition
   */
  let voronoiPartition = async function (arg0_geom, arg1_seeds, arg2_simp, arg3_small) {
    let simp = (arg2_simp !== undefined) ? arg2_simp : 0.001;
    let small = (arg3_small !== undefined) ? arg3_small : 0.0005;
    if (!arg0_geom) return arg1_seeds.map(function () { return null; });
    if (arg1_seeds.length === 1) {
      return [await lib.sc.repairAndNormaliseGeom(arg0_geom, simp, small)];
    }
    let b = lib.GeosFramework.bounds(arg0_geom);
    if (!b) return arg1_seeds.map(function () { return null; });
    let env_gj = lib.GeosFramework.makeBox(b[0] - 10.0, b[1] - 10.0, b[2] + 10.0, b[3] + 10.0);
    let pts = arg1_seeds.map(function (s) { return { coordinates: [Number(s[0]), Number(s[1])], type: "Point" }; });
    let mp_gj = { coordinates: pts.map(function (p) { return p.coordinates; }), type: "MultiPoint" };

    let { geos, helpers } = await lib.GeosFramework.initGeos();
    let mp_ptr = 0;
    let env_ptr = 0;
    let vd_ptr = 0;
    let vd_gj = null;
    try {
      mp_ptr = helpers.geojsonToGeosGeom(mp_gj, geos);
      env_ptr = helpers.geojsonToGeosGeom(env_gj, geos);
      vd_ptr = geos.GEOSVoronoiDiagram(mp_ptr, env_ptr, 0.0, 0);
      if (vd_ptr && !geos.GEOSisEmpty(vd_ptr)) vd_gj = helpers.geosGeomToGeojson(vd_ptr, geos);
    } finally {
      if (vd_ptr) geos.GEOSGeom_destroy(vd_ptr);
      if (env_ptr) geos.GEOSGeom_destroy(env_ptr);
      if (mp_ptr) geos.GEOSGeom_destroy(mp_ptr);
    }
    if (!vd_gj || !vd_gj.geometries) return arg1_seeds.map(function () { return null; });

    let cells = arg1_seeds.map(function () { return null; });
    for (let i = 0; i < vd_gj.geometries.length; i++) {
      let poly = vd_gj.geometries[i];
      let matched_idx = null;
      for (let p_i = 0; p_i < pts.length; p_i++) {
        let pt = pts[p_i];
        if ((await lib.GeosFramework.contains(poly, pt)) || (await lib.GeosFramework.distance(poly, pt)) < 1e-6) {
          matched_idx = p_i;
          break;
        }
      }
      if (matched_idx === null) {
        let pc = await lib.GeosFramework.centroid(poly);
        let pc_pt = pc ? { coordinates: pc, type: "Point" } : null;
        let best_d = 1e18;
        for (let p_i = 0; p_i < pts.length; p_i++) {
          let d = pc_pt ? await lib.GeosFramework.distance(pc_pt, pts[p_i]) : 1e18;
          if (d < best_d) { best_d = d; matched_idx = p_i; }
        }
      }
      cells[matched_idx] = cells[matched_idx] ? await lib.uGeoms([cells[matched_idx], poly]) : poly;
    }

    let out = [];
    for (let i = 0; i < cells.length; i++) {
      out.push(cells[i] ? await clipNorm(arg0_geom, cells[i], simp, small) : null);
    }
    //Return statement
    return out;
  };

  /**
   * Decodes a GeoPackage geometry BLOB (strips GPB header and converts WKB via `GeosFramework`).
   * @alias centaur.helpers.decodeGpkgWkb
   */
  let decodeGpkgWkb = async function (arg0_blob) {
    if (!arg0_blob || arg0_blob.length < 12) return null;
    let flags = arg0_blob[3];
    let env_ind = (flags >> 1) & 0x07;
    let env_map = { 0: 0, 1: 32, 2: 48, 3: 48, 4: 64 };
    let env_bytes = env_map[env_ind] || 0;
    let wkb = arg0_blob.subarray(8 + env_bytes);
    //Return statement
    return lib.GeosFramework.wkbToGeojson(wkb);
  };

  /**
   * Parses an RFC-4180 CSV file into an array of row objects keyed by header names.
   * @alias centaur.helpers.parseCsvRows
   */
  let parseCsvRows = function (arg0_path) {
    let text = fs.readFileSync(arg0_path, "utf8");
    let rows = [];
    let cur_row = [];
    let cur_val = "";
    let in_quotes = false;
    for (let i = 0; i < text.length; i++) {
      let ch = text[i];
      if (in_quotes) {
        if (ch === "\"" && text[i + 1] === "\"") {
          cur_val += "\"";
          i++;
        } else if (ch === "\"") {
          in_quotes = false;
        } else {
          cur_val += ch;
        }
      } else if (ch === "\"") {
        in_quotes = true;
      } else if (ch === ",") {
        cur_row.push(cur_val);
        cur_val = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        cur_row.push(cur_val);
        if (cur_row.length > 1 || cur_row[0] !== "") rows.push(cur_row);
        cur_row = [];
        cur_val = "";
      } else {
        cur_val += ch;
      }
    }
    if (cur_val.length > 0 || cur_row.length > 0) {
      cur_row.push(cur_val);
      rows.push(cur_row);
    }
    if (rows.length < 2) return [];
    let headers = rows[0];
    let out = [];
    for (let i = 1; i < rows.length; i++) {
      let r = rows[i];
      let obj = {};
      for (let x = 0; x < headers.length; x++) obj[headers[x]] = (r[x] !== undefined) ? r[x] : "";
      out.push(obj);
    }
    //Return statement
    return out;
  };

  /**
   * Returns union of non-NCA, non-excluded AtlasHCB polygons active on YYYYMMDD integer `arg2_date_n`.
   * @alias centaur.helpers.ahcbActiveUnion
   */
  let ahcbActiveUnion = async function (arg0_recs, arg1_shapes, arg2_date_n, arg3_excl_ids) {
    let parts = [];
    for (let i = 0; i < arg0_recs.length; i++) {
      let rec = arg0_recs[i];
      let rid = String(rec.ID || "").trim();
      let nm_raw = String(rec.NAME || "").trim();
      if ((arg3_excl_ids && arg3_excl_ids.has(rid)) || rid.toLowerCase().includes("_nca") || /\bNCA\b/.test(nm_raw.toUpperCase())) continue;
      if (parseInt(rec.START_N, 10) <= arg2_date_n && arg2_date_n <= parseInt(rec.END_N, 10)) {
        let g = await lib.repairGeom(arg1_shapes[i]);
        if (g) parts.push(g);
      }
    }
    //Return statement
    return (parts.length > 0) ? await lib.uGeoms(parts) : null;
  };

  /**
   * Returns dissolved non-NCA AtlasHCB counties for `arg2_states_set` active on `arg3_date_n`.
   * @alias centaur.helpers.dissolveAhcbCounties
   */
  let dissolveAhcbCounties = async function (arg0_recs, arg1_shapes, arg2_states_set, arg3_date_n, arg4_include, arg5_exclude) {
    let parts = [];
    let inc = arg4_include ? arg4_include.map(function (s) { return s.toLowerCase(); }) : null;
    let exc = arg5_exclude ? arg5_exclude.map(function (s) { return s.toLowerCase(); }) : null;
    for (let i = 0; i < arg0_recs.length; i++) {
      let rec = arg0_recs[i];
      let rid = String(rec.ID || "").trim();
      let nm_raw = String(rec.NAME || "").trim();
      if (rid.toLowerCase().includes("_nca") || /\bNCA\b/.test(nm_raw.toUpperCase())) continue;
      let st = String(rec.STATE_TERR || "").trim();
      if (!arg2_states_set.has(st)) continue;
      if (!(parseInt(rec.START_N, 10) <= arg3_date_n && arg3_date_n <= parseInt(rec.END_N, 10))) continue;
      let nm_l = nm_raw.toLowerCase();
      if (inc && !inc.some(function (k) { return nm_l.includes(k); })) continue;
      if (exc && exc.some(function (k) { return nm_l.includes(k); })) continue;
      let g = await lib.repairGeom(arg1_shapes[i]);
      if (g) parts.push(g);
    }
    //Return statement
    return (parts.length > 0) ? await lib.uGeoms(parts) : null;
  };

  module.exports = {
    ahcbActiveUnion: ahcbActiveUnion,
    caEnglishName: caEnglishName,
    CENTAUR_RAW: CENTAUR_RAW,
    cleanCaName: cleanCaName,
    clipNorm: clipNorm,
    collapseIntervals: collapseIntervals,
    decodeGpkgWkb: decodeGpkgWkb,
    dissolveAhcbCounties: dissolveAhcbCounties,
    fastPrepGeom: fastPrepGeom,
    GIS_CACHE: GIS_CACHE,
    loadCoastlineMasks: loadCoastlineMasks,
    loadOhmRelations: loadOhmRelations,
    META_PATH: META_PATH,
    normTitleUs: normTitleUs,
    parseCsvRows: parseCsvRows,
    parseOhmDate: parseOhmDate,
    polygonizeLines: polygonizeLines,
    qcEndonym: qcEndonym,
    RAW_CC: RAW_CC,
    RAW_SH: RAW_SH,
    restoreQcDiacritics: restoreQcDiacritics,
    TS_2026_END: TS_2026_END,
    voronoiPartition: voronoiPartition
  };
}
