//Initialise functions
{
  let BACKTICK_HACEK_MAP = {
    "`C": "Č", "`c": "č", "`D": "Ď", "`d": "ď",
    "`E": "Ě", "`e": "ě", "`N": "Ň", "`n": "ň",
    "`R": "Ř", "`r": "ř", "`S": "Š", "`s": "š",
    "`T": "Ť", "`t": "ť", "`U": "Ů", "`u": "ů",
    "`Z": "Ž", "`z": "ž"
  };

  let COUNTRY_ALIASES = {
    "czech rep.": "czechia",
    "czech republic": "czechia",
    "england and wales": "united kingdom",
    "great britain": "united kingdom",
    "korea": "south korea",
    "macedonia": "north macedonia",
    "people's republic of china": "china",
    "prc": "china",
    "republic of korea": "south korea",
    "russian federation": "russia",
    "scotland": "united kingdom",
    "skorea": "south korea",
    "the netherlands": "netherlands",
    "turkey-in-europe": "turkey",
    "turkiye": "turkey",
    "uk": "united kingdom",
    "united states": "united states of america",
    "uniteds": "united states of america",
    "usa": "united states of america",
    "viet nam": "vietnam"
  };

  let HACEK_APOSTROPHE_COUNTRIES = new Set([
    "belarus", "bosnia and herzegovina", "bulgaria", "croatia", "czechia",
    "czech republic", "estonia", "kazakhstan", "kosovo", "latvia",
    "lithuania", "moldova", "mongolia", "montenegro", "north macedonia",
    "poland", "russia", "serbia", "slovakia", "slovenia", "ukraine", "ussr"
  ]);

  let LITHUANIA_SAVIVALDYBE_MAP = {
    "akmenes rajono savivaldybe": "Naujoji Akmenė",
    "alytus miesto savivaldybe": "Alytus",
    "alytus rajono savivaldybe": "Alytus",
    "anyksciu rajono savivaldybe": "Anykščiai",
    "birstono savivaldybe": "Birštonas",
    "birzu rajono savivaldybe": "Biržai",
    "druskininku savivaldybe": "Druskininkai",
    "elektrenu savivaldybe": "Elektrėnai",
    "ignalinos rajono savivaldybe": "Ignalina",
    "jonavos rajono savivaldybe": "Jonava",
    "joniskio rajono savivaldybe": "Joniškis",
    "jurbarko rajono savivaldybe": "Jurbarkas",
    "kaisiadoriu rajono savivaldybe": "Kaišiadorys",
    "kalvarijos savivaldybe": "Kalvarija",
    "kauno miesto savivaldybe": "Kaunas",
    "kauno rajono savivaldybe": "Kaunas",
    "kazlu rudos savivaldybe": "Kazlų Rūda",
    "kedainiu rajono savivaldybe": "Kėdainiai",
    "kelmes rajono savivaldybe": "Kelmė",
    "klaipedos miesto savivaldybe": "Klaipėda",
    "klaipedos rajono savivaldybe": "Gargždai",
    "kretingos rajono savivaldybe": "Kretinga",
    "kupiskio rajono savivaldybe": "Kupiškis",
    "lazdiju rajono savivaldybe": "Lazdijai",
    "marijampoles savivaldybe": "Marijampolė",
    "mazeikiu rajono savivaldybe": "Mažeikiai",
    "moletu rajono savivaldybe": "Molėtai",
    "neringos savivaldybe": "Nida",
    "pagegiu savivaldybe": "Pagėgiai",
    "pakruojo rajono savivaldybe": "Pakruojis",
    "palangos miesto savivaldybe": "Palanga",
    "panevezio miesto savivaldybe": "Panevėžys",
    "panevezio rajono savivaldybe": "Panevėžys",
    "pasvalio rajono savivaldybe": "Pasvalys",
    "plunges rajono savivaldybe": "Plungė",
    "prienu rajono savivaldybe": "Prienai",
    "radviliskio rajono savivaldybe": "Radviliškis",
    "raseiniu rajono savivaldybe": "Raseiniai",
    "rietavo savivaldybe": "Rietavas",
    "rokiskio rajono savivaldybe": "Rokiškis",
    "sakiu rajono savivaldybe": "Šakiai",
    "salcininku rajono savivaldybe": "Šalčininkai",
    "siauliu miesto savivaldybe": "Šiauliai",
    "siauliu rajono savivaldybe": "Šiauliai",
    "silales rajono savivaldybe": "Šilalė",
    "silutes rajono savivaldybe": "Šilutė",
    "sirvintu rajono savivaldybe": "Širvintos",
    "skuodo rajono savivaldybe": "Skuodas",
    "svencioniu rajono savivaldybe": "Švenčionys",
    "taurages rajono savivaldybe": "Tauragė",
    "telsiu rajono savivaldybe": "Telšiai",
    "traku rajono savivaldybe": "Trakai",
    "ukmerges rajono savivaldybe": "Ukmergė",
    "utenos rajono savivaldybe": "Utena",
    "varenos rajono savivaldybe": "Varėna",
    "vilkaviskio rajono savivaldybe": "Vilkaviškis",
    "vilniaus miesto savivaldybe": "Vilnius",
    "vilniaus rajono savivaldybe": "Vilnius",
    "visagino savivaldybe": "Visaginas",
    "zarasu rajono savivaldybe": "Zarasai"
  };

  let LOWERCASE_PARTICLES = new Set([
    "al", "am", "an", "and", "auf", "bei", "bin", "da", "das", "de", "del",
    "den", "der", "des", "di", "do", "dos", "du", "e", "el", "en", "ibn",
    "il", "im", "in", "la", "las", "le", "les", "los", "of", "on", "sous",
    "sur", "the", "van", "von", "y"
  ]);

  let ROMAN_NUMERALS_RE = /^(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/;

  let stadester_name_normaliser = {
    _cached_amalg_cfg: undefined,
    _cached_boundary_manifest: undefined,
    _cached_boundary_shards: {},
    _cached_metro_cfg: undefined,
    _cached_non_hab_res: undefined,

    /**
     * Removes statistical/administrative boundary prefixes and suffixes across all 14 global macro-regions.
     * @alias stadester_name_normaliser.cleanStatisticalWrapper
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     *
     * @returns {string}
     */
    cleanStatisticalWrapper (arg0_name, arg1_country) {
      //Convert from parameters
      let country_low = this.normaliseCountryName(arg1_country);
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return "";

      //Function body
      let fold = this.foldAscii(s);
      if (country_low === "lithuania" || fold.endsWith("savivaldybe")) {
        let lt_hit = LITHUANIA_SAVIVALDYBE_MAP[fold];
        if (lt_hit) return lt_hit;
        s = s.replace(/\s+(?:rajono|miesto)?\s*savivaldyb[eė]$/i, "").trim();
      }
      if (country_low === "estonia")
        s = s.replace(/\s+(?:linn|vald|alev|alevik)$/i, "").trim();
      if (country_low === "romania" || country_low === "moldova")
        s = s.replace(/^(?:Municipiul|Ora[şș](?:ul)?|Oras|Comuna)\s+/i, "").trim();
      if (country_low === "bulgaria") {
        if (/^stolichna$/i.test(fold)) return "Sofia";
        s = s.replace(/^(?:Obshtina|Община)\s+/i, "").trim();
      }
      if (country_low === "albania")
        s = s.replace(/^Bashkia\s+/i, "").trim();
      if (country_low === "greece")
        s = s.replace(/^(?:Dimos|Koinotita|Δήμος|Κοινότητα)\s+/i, "").trim();
      if (country_low === "croatia")
        s = s.replace(/^(?:Grad|Općina)\s+/i, "").trim();
      if (country_low === "indonesia")
        s = s.replace(/^(?:Kota\s+Administrasi|Kabupaten|Kota)\s+/i, "").trim();
      if (country_low === "ukraine")
        s = s.replace(/\s+(?:miska|selyshchna|silska)\s+hromada$/i, "").trim();
      if (country_low === "russia" || country_low === "belarus" || country_low === "kazakhstan")
        s = s.replace(/^(?:Gorodskoy\s+okrug|Gorod|PGT)\s+/i, "").trim();
      if (country_low === "germany" || country_low === "austria" || country_low === "switzerland") {
        s = s
          .replace(/^(?:Universitäts-\s*und\s*Hansestadt|Freie\s+und\s+Hansestadt|Hansestadt|Kreisfreie\s+Stadt|Landeshauptstadt|Große\s+Kreisstadt|Bergstadt|Kurstadt|Stadt)\s+/i, "")
          .replace(/\ba\.\s*d\.\s*/gi, "an der ")
          .replace(/\bb\.\s*Pr\./gi, "bei Prag")
          .replace(/\bb\.\s*München/gi, "bei München")
          .replace(/\bv\.\s*d\.\s*Höhe/gi, "vor der Höhe")
          .replace(/\bi\.\s*d\.\s*OPf\./gi, "in der Oberpfalz")
          .replace(/\ba\.\s*M\./gi, "am Main")
          .replace(/\ba\.\s*Lech/gi, "am Lech")
          .trim();
      }
      if (country_low === "czech republic" || country_low === "czechia") {
        s = s
          .replace(/\ba\.\s*d\.\s*Moldau/gi, "nad Vltavou")
          .replace(/\bb\.\s*Pr\./gi, "bei Prag")
          .trim();
      }
      if (country_low === "bangladesh" || country_low === "india")
        s = s.replace(/\s+(?:Adarsha\s+Sadar|Sadar\s+Dakshin|Sadar)$/i, "").trim();
      if (country_low === "malta")
        s = s.replace(/\s+and\s+comino$/i, "").trim();
      if (country_low === "turkey") {
        s = s
          .replace(/\bguengoeren\b/gi, "Güngören")
          .replace(/\bcengelkoey\b/gi, "Çengelköy")
          .replace(/\bkuecuek\b/gi, "Küçük")
          .replace(/goeren\b/gi, "gören")
          .replace(/koey\b/gi, "köy")
          .replace(/uefer\b/gi, "üfer")
          .replace(/uerpinar\b/gi, "ürpınar");
      }

      if (/^City and County of the City of London$/i.test(s)) return "City of London";
      s = s.replace(/^(?:canton|commune|municipalit[eé]|gouvernement\s+r[eé]gional|communaut[eé]\s+de\s+communes|arrondissement)\s+(?:d'|de\s+la\s+|de\s+l'|du\s+|des\s+|de\s+)/i, "").trim();
      s = s.replace(/\s+County$/i, "").trim();
      s = s.replace(/^qathet\s+[A-Z]$/i, "qathet").trim();
      s = s.replace(/^(?:City|Town|Village|Borough|Municipality|Region)\s+of\s+(?!London\b|Rocks\b|the Dalles\b|Refuge\b)/i, "").trim();
      s = s.replace(/^(?:Kingdom|Empire|Sultanate|Principality|Duchy|Republic|Khanate|Emirate|Caliphate|Confederacy|Protectorate|Viceroyalty)\s+of\s+/i, "").trim();
      s = s.replace(/\s+(?:Sultanate|Kingdom|Irrigation Core)$/i, "").trim();
      s = s.replace(/^Greater\s+(?=[A-Z])/i, "");
      s = s.replace(/\s*\[(?:stad|agglom\.?|city|urban area|metro)\]\s*$/i, "").trim();
      s = s.replace(/\s*\((?:CDP|CCD|MSA|UA|OG|LGA|UCL|SUA|CSD|CMA|balance|urban area|agglomeration|municipality|commune|district|greater city|metro|city)\)\s*$/i, "").trim();
      s = s.replace(/\s+(?:Central Business District|Metropolitan Borough|District Municipality|Metropolitan Municipality|Local Municipality|Municipal Corporation|Census Town|Nagar Panchayat|Cantonment Board|Urban Area|Unincorporated|CDP|CCD)$/i, "").trim();
      s = s.replace(/\s+(?:\d{4}\/\d+|\d+\.\d+|MMA\d+|OO\d+|UCA)$/i, "").trim();

      //Return statement
      return s;
    },

    /**
     * Strips modern infrastructure/excavation survey prefixes & suffixes from prehistoric sites to recover clean locality names.
     * @alias stadester_name_normaliser.cleanPrehistoricModernSurveyName
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    cleanPrehistoricModernSurveyName (arg0_name) {
      //Convert from parameters
      let raw = String(arg0_name || "").trim();

      //Guard clauses
      if (!raw) return "";

      //Function body
      let s = raw
        .replace(/\s*\([^)]*$/, "")
        .replace(/\s+\b[A-Z]\d{3}\b/g, "")
        .replace(/\s*\((?:AK|WS)\s*\d+\)?/gi, "")
        .replace(/^(?:Rural Municipality of|The Village of)\s+/i, "")
        .replace(/^\d+(?:[-–]\d+)?\s+(?=[A-Z])/i, "")
        .replace(/^(?:RAF|HMS|Marne Barracks|Langeled Receiving Facilities)\s+/i, "")
        .replace(/^.*?\bwatermain\s+pipeline\s+(?:[A-Z][a-z]+\s+and\s+)?/i, "")
        .replace(/^(?:New\s+School\s+Site|Bell\s+Language\s+School|School\s+Close(?:\s*\([^)]*\))?)\s+/i, "")
        .replace(/^(?:Manor\s+Farm|Hall\s+Farm|Airfield\s+Farm|Eton\s+Rowing\s+Lake|Saltwood\s+Tunnel|Rectory\s+Farm|Grange\s+Farm|Home\s+Farm|North\s+Park\s+Farm)\s+/i, "")
        .replace(/\s+(?:Catterick\s+Richmondshire|North\s+Kesteven|Richmondshire|North\s+Elmham|Bassetlaw|Cambridge|Wakefield|Sheffield|Barnsley|Cullompton|Easington)$/i, function (arg0_m) {
          let m = arg0_m.trim();
          if (/^(?:Catterick\s+Richmondshire)$/i.test(m)) return " Catterick";
          if (/^(?:North\s+Elmham)$/i.test(m)) return " North Elmham";
          return "";
        })
        .replace(/\s+(?:Airport|Golf\s+Course|Bypass(?:\s+Area\s+[A-Z0-9]+|\s+site\s+\d+)?|Primary\s+School|Language\s+School|Receiving\s+Facilities|Barracks|Manor\s+Farm|Hall\s+Farm|Rowing\s+Lake|Tunnel|Wind\s+Farm|Halls\s+of\s+Residence|Reservoir|Gravel\s+Pit|Sewage\s+Works|Docks|Provinciebaan|Toll\s+site\s+\d+)$/i, "")
        .replace(/\s{2,}/g, " ")
        .trim();

      if (/[A-Za-z]/.test(s) && /[\u0406\u0456\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0410\u0415\u041E\u0420\u0421\u0425]/.test(s)) {
        let homo = {
          "\u0406": "I", "\u0456": "i", "\u0430": "a", "\u0435": "e", "\u043E": "o",
          "\u0440": "p", "\u0441": "c", "\u0443": "y", "\u0445": "x",
          "\u0410": "A", "\u0415": "E", "\u041E": "O", "\u0420": "P", "\u0421": "C", "\u0425": "X"
        };
        s = s.replace(/[\u0406\u0456\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0410\u0415\u041E\u0420\u0421\u0425]/g, function (arg0_ch) {
          return homo[arg0_ch] || arg0_ch;
        });
      }

      if (/^St\s+Athans$/i.test(s)) s = "St Athan";
      if (/^Swinethorpe\b/i.test(s)) s = "Swinethorpe";
      if (/^Spong\s+Hill\s+North\s+Elmham$/i.test(s)) s = "North Elmham";
      if (/^Kilton\s+Thorpe\s+Lane$/i.test(s)) s = "Kilton Thorpe";

      //Return statement
      return s;
    },

    /**
     * Decodes Populstat backtick and Slavic apostrophe haceks, fixes unbalanced parentheses, and trims stray quotes.
     * @alias stadester_name_normaliser.decodeHaceksAndQuotes
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     *
     * @returns {string}
     */
    decodeHaceksAndQuotes (arg0_name, arg1_country) {
      //Convert from parameters
      let country_low = this.normaliseCountryName(arg1_country);
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return "";

      //Function body
      let keys = Object.keys(BACKTICK_HACEK_MAP);
      for (let i = 0; i < keys.length; i++) {
        if (s.includes(keys[i]))
          s = s.split(keys[i]).join(BACKTICK_HACEK_MAP[keys[i]]);
      }

      if (country_low === "united kingdom" || country_low === "ireland")
        s = s.replace(/^'+([A-Z])/, "$1");

      s = s.replace(/`/g, "").replace(/["\u201C\u201D]/g, "").replace(/\\/g, " ").trim();
      let is_slavic_hacek = (!country_low || HACEK_APOSTROPHE_COUNTRIES.has(country_low));
      if (is_slavic_hacek) {
        s = s
          .replace(/(^|[\s\-])'C([a-z])/g, "$1Č$2")
          .replace(/(^|[\s\-])'S([a-z])/g, "$1Š$2")
          .replace(/(^|[\s\-])'Z([a-z])/g, "$1Ž$2")
          .replace(/(^|[\s\-])'R([a-z])/g, "$1Ř$2")
          .replace(/([A-Za-z])'c(?=[a-z]|$)/g, "$1č")
          .replace(/([A-Za-z])'s(?=[a-z]|$)/g, "$1š")
          .replace(/([A-Za-z])'z(?=[a-z]|$)/g, "$1ž")
          .replace(/([A-Za-z])'r(?=[a-z]|$)/g, "$1ř");
        s = s.replace(/d'z/gi, "dž");
        if (country_low === "ukraine" || country_low === "russia" || country_low === "belarus" || country_low === "ussr") {
          s = s
            .replace(/s'k\b/gi, "sk")
            .replace(/s'kyj\b/gi, "skyi")
            .replace(/l's'k/gi, "lsk")
            .replace(/n's'k/gi, "nsk")
            .replace(/([bcdfghjklmnpqrstvwxyz])'([bcdfghjklmnpqrstvwxyz])/gi, "$1$2")
            .replace(/l'\b/gi, "l");
        }
      }

      if (s.includes("(") && !s.includes(")"))
        s = s.replace(/\s*\([^)]*$/, "").trim();

      s = s.replace(/`/g, "").replace(/\s+/g, " ").trim();

      //Return statement
      return s;
    },

    /**
     * Decodes HTML entities (`&apos;`, `&amp;`, `&quot;`) before any semicolon splitting.
     * @alias stadester_name_normaliser.decodeHtmlEntities
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    decodeHtmlEntities (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return "";

      //Function body
      s = s
        .replace(/&apos;?/gi, "'")
        .replace(/&#39;?/g, "'")
        .replace(/&amp;?/gi, "&")
        .replace(/&quot;?/gi, "\"")
        .replace(/&lt;?/gi, "")
        .replace(/&gt;?/gi, "");

      //Return statement
      return s.trim();
    },

    /**
     * Folds Unicode string into lowercase ASCII for deterministic table lookups.
     * @alias stadester_name_normaliser.foldAscii
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    foldAscii (arg0_str) {
      //Convert from parameters
      let raw = String(arg0_str || "").trim().toLowerCase();

      //Return statement
      return raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/ł/g, "l")
        .replace(/đ/g, "d")
        .replace(/ø/g, "o")
        .replace(/ß/g, "ss")
        .replace(/ı/g, "i")
        .replace(/ğ/g, "g")
        .replace(/ş/g, "s")
        .replace(/ç/g, "c")
        .replace(/ö/g, "o")
        .replace(/ü/g, "u")
        .replace(/\s+/g, " ")
        .trim();
    },

    /**
     * Computes Haversine distance in kilometres between two `[lat, lng]` coordinate pairs.
     * @alias stadester_name_normaliser.haversineKm
     *
     * @param {Array<number>} arg0_a
     * @param {Array<number>} arg1_b
     *
     * @returns {number}
     */
    haversineKm (arg0_a, arg1_b) {
      //Convert from parameters
      let a = arg0_a;
      let b = arg1_b;

      //Guard clauses
      if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity;

      //Declare local instance variables
      let d_lat = (Number(b[0]) - Number(a[0]))*Math.PI/180;
      let d_lng = (Number(b[1]) - Number(a[1]))*Math.PI/180;
      let la1 = Number(a[0])*Math.PI/180;
      let la2 = Number(b[0])*Math.PI/180;
      let h = Math.sin(d_lat*0.5)*Math.sin(d_lat*0.5) +
        Math.cos(la1)*Math.cos(la2)*Math.sin(d_lng*0.5)*Math.sin(d_lng*0.5);

      //Return statement
      return 12742*Math.asin(Math.min(1, Math.sqrt(h)));
    },

    /**
     * Returns true when a settlement label is a non-habitation test string, cave, hypogeum, quarry, kurgan, or survey code.
     * @alias stadester_name_normaliser.isJunkOrSurveyCode
     *
     * @param {string} arg0_name
     *
     * @returns {boolean}
     */
    isJunkOrSurveyCode (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return true;

      //Function body
      let low = s.toLowerCase();
      let fold_low = this.foldAscii(s);
      if (/^(?:teste\d*|unknown|unnamed|vanished|none|null|petroglyph|rock_painting|geoglifo(?:\s+\d+)?|greater valletta|rabat-sale|ruhr|hatay|northern beaches|lubnan ash-shamali|arzhan|mugur-sargol|lekoa|latgale)$/i.test(fold_low))
        return true;
      if (/_wfl|_none|proyecto_|cmn_|sitionn_fase_/i.test(low))
        return true;
      if (/\b(?:marz|meng|shire|pisanitsa|megaliths?|circuit wall|kurgan|tumulus|dolmen|menhir|arzhan(?:[- ]\d+)?|mura\s+dell|al-malikeyyeh|borinage|petroglifos?|geoglifos?|petroglyph|dhibi|rockshelter)\b|\bmah\.?$|\bba'?albak\s*-\s*al-harmal\b|\ben omgewing$/i.test(fold_low))
        return true;
      if (/\b(?:parcela\s+[a-z0-9]|sector\s+[a-z0-9]|antler mattock|roman city wall of|boulevard p[eé]riph[eé]rique|transport museum|opera house|uniwersytet)\b|s\.r\.o\.|\b[A-Z]\d{3}\b/i.test(s))
        return true;
      if (/^\d+[-–]?\d*\s+.*(?:street|road|lane|avenue|house|terrace)\b/i.test(s) || /^(?:Rue|Quai|ZAC|Ilot)\s+/i.test(s))
        return true;
      if (/^(?:Gorz[oó]w Wielkopolski|Inowroc[lł]aw-M[aą]twy|[SŚ]rem)\s+\d+$/i.test(s))
        return true;
      if (/^(?:[A-Z]{1,4}[- ]?\d{2,4}(?:[-/]\d+)?|\d{1,3}[A-Z]{1,3}[- ]?\d*|[A-Z]\.\d+\.\d+|[A-Z]-\w{1,4})$/.test(s))
        return true;
      if (/^[A-Z]\.[A-Z]\.\d+/.test(s))
        return true;
      if (/^bom\s+/i.test(s) || /^basin\s+of\s+mexico\b/i.test(s) || /\bsurvey(?:\s+site)?\b/i.test(s) || /\b(?:CU|TE|TM|TX|IX|CH|ZU|XO)(?:-[A-Z]{1,3}){1,3}-\d+\b/i.test(s))
        return true;
      if (/^(?:oficina salitrera|ruinas de|rejon placu|osiedle\s+|camino\s+in[ck]a\b)/i.test(s) || /^(?:estructuras|sba)$/i.test(s) || /^[A-Z]{2}\d{2}\s*-\s*/.test(s))
        return true;
      if (/\b(?:arte rupestre|pinturas? rupestres?|abrigo rocoso|camino\s+(?:in[ck]a|pre-?hisp[aá]nico|qp\b)|qhapaq\s+[ñn]an|segmento\s+de\s+camino|puente\s+y\s+camino|sitio\s+arqueol[oó]gico|zona\s+arqueol[oó]gica|variante\s+tol[uú])\b|^\s*(?:t\.\s*camino|tramo\s+[a-z0-9]|osiedle\s+|torre\s+\d+[a-z]?\.\s*sitio)/i.test(s))
        return true;
      if (/^\d+(?:[-./]\d+)*$/.test(s) || /^(?:sambaqui\b|hf\s+sar\s+pictograf|cr\d{3}\b|abrigo\s+toca\b|archeological\s+site\b|cueva\s+de\s+|arqueol[oó]gico\b)/i.test(s))
        return true;
      if (/(?:^|[\s(])(?:zodme|recolecci[oó]n|muestreo|entidad\s+(?:arqueol[oó]gica|hist[oó]rica)|concentraci[oó]n\s+(?:de\s+|l[ií]tica|cer[aá]mica|\d+$)|clúster|burial\s+cluster|medical\s+cluster|abrigo\s+del\s+arco|humedal\s+costero|l[ií]nea\s+transmisi[oó]n|mano\s+de\s+moler|mal\s+ubicado|no\s+reporta|no\s+informa|[aá]rea\s+(?:de\s+)?(?:exploraci[oó]n|perforaci[oó]n|arqueol[oó]gica|dep[oó]sito|inter[eé]s)|punto\s+de\s+(?:torre|observaci[oó]n)|sobreancho\s+torre|ap-por|lv\s*-\s*sar|reporte\s+hf|sua\s+ii|kilo\.|pre-inca|yacimiento|trinchera|colecci[oó]n|afloramiento\s+rocoso|ciudadela\s+estudiantil|el\s+tugurio|plaza\s+del\s+mundo|cueva\s+en\s+el\s+paramo|reducto\s+de\s+paya|almacaf[eé]|terraza\s+(?:norte|chumbe)|acac[ií]as\s+zona|zona\s+norte|colina\s+moravia|medell[ií]n-la\s+virginia|boyaca\s+giralda|sitio\s+\d+|cemiterio|cemit[eé]rio|paradero\s+ind[ií]gena|ro[cç]a\s+do)(?:$|[\s),.:;])/i.test(s))
        return true;
      if (/^(?:sar\s+|hf(?:\s+|-)(?:estructura|ceramica|liticos|sar)|hf_|cl_\d|rs\s+|cueva\s+\d|perfil\s+\d+|campamento\s+revenidero|localidad$|gps$|sab$|pdn$|slp$|er-sls$|mor-ha$|m\.a\.\s+|butant[aá]n$|piedra\s+la\s+cueva$|recolecci[oó]n\b|ps\d+|torre$|torres\s+\d|torre\s+\d|poste$|punto$|campo$|loc$|arq$|phc$|uia$|pii$|pst$|sa-ns$|ciat$|umg$|aia\b|arq\d|a\.m\.i\.|a2pp|bz\d|sector[ivx0-9]{2,}|reporte\s+mano_moler|pozo\s*#|se\s+purnio\s+torre$|[a-z]{2}-[a-z]{2}-\d+$|pe-\d+-cm$|tam-\d+$|alunorte$|contexto\s+(?:arqueol[oó]gico|\d)|estructuras?\s+(?:piedra|circulares)|mina\s+(?:la\s+guacamaya|de\s+los\s+cerros\s+negros)|tres\s+ha$|sitios?\s+\d|talleres\s+del\s+|hacha\s+gigante\s+de\s+piedra$|entidad\s+de\s+car[aá]cter|zona\s+oriental$|reasentamiento\b|campo\s+marte\s+\d+|combate\s+|piii\s+oi$|termocauca$|(?:yac|pvi|llsj|mfsa|ptf)$|chin\s+(?:state|hills)$|kayah\s+state$|karenni\s+states?$)/i.test(s) || /(?:_vda_|_mcpio\b|\bvda\.\s+|\bsitio\s+(?:torre|uno|dos)\b|\s-\s*sitio$|complejo\s+(?:arqueol[oó]gico|pictogr[aá]fico)|residencial\s+interlagos|caparu\s+phase|[aá]rea\s+de\s+rs|\bfinca\s+(?:santa\s+cruz|el\s+silo|everth\s+lomelin)|\d+per\b|-arq$)/i.test(s) || /\s+(?:ps(?:\s+\d+)?|ump|aie|jrs)$/i.test(s))
        return true;
      if (/(?:iseki|chousa|ch[oō]sa|dai\d+ji|kofun|kaizuka|goindol|jiseokmyo|paechong|gobun|jouato|j[oō]ato|\bsite$|[（(].*chousa)/i.test(s) || /\b(?:city\s+wall|dervish\s+of|readaptaci[oó]n\s+social|barekamut'yan|nature\s+reserve|irrigation\s+core)\b/i.test(s))
        return true;
      if (/\b(?:settlement|survey|region)$/i.test(s) || /\b(?:sewage treatment|waste treatment|playing fields|development zones?|interchange and library)\b/i.test(s) || /\blake\s+(?:north|south|east|west)\b/i.test(s) || /^cerro\s+de\s+/i.test(s))
        return true;

      if (this._cached_non_hab_res === undefined) {
        let cfg = this.loadMetroSubdivisions();
        let pats = (cfg && Array.isArray(cfg.non_habitation_regexes)) ? cfg.non_habitation_regexes : [];
        this._cached_non_hab_res = pats.map(function (arg0_p) { return new RegExp(arg0_p, "i"); });
      }
      for (let i = 0; i < this._cached_non_hab_res.length; i++) {
        if (this._cached_non_hab_res[i].test(s) || this._cached_non_hab_res[i].test(this.foldAscii(s)))
          return true;
      }

      //Return statement
      return false;
    },

    /**
     * Alias of `isJunkOrSurveyCode` for explicit non-habitation filtering.
     * @alias stadester_name_normaliser.isNonHabitationFeature
     *
     * @param {string} arg0_name
     *
     * @returns {boolean}
     */
    isNonHabitationFeature (arg0_name) {
      //Return statement
      return this.isJunkOrSurveyCode(arg0_name);
    },

    /**
     * Returns true when a label is an opaque, locationless archaeological survey/excavation identifier.
     * Preserves clearly named archaeological sites (e.g. `Caltonac`, `Los Teteles de Ocotitla`, `Oyameles South`).
     * @alias stadester_name_normaliser.isOpaqueArchIdentifier
     *
     * @param {string} arg0_name
     *
     * @returns {boolean}
     */
    isOpaqueArchIdentifier (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return true;

      //Return statement
      return /^(?:12L1-4|Area\s+[A-Z0-9]{1,3}|Site\s+[A-Z0-9]{1,3}|FA\d{4,}|WR-\d+|\d{2,3}-\d{2}(?:-\d{2})?(?:-[A-Z])?|M\.V\.\s*\d+|ML-\d+|IF-\d+|SJ-\d+-\d+|KS-\d+|MR\s*\d+|3\s*b|4\s*Arm|PV\s*\d+\s+\S+|PVC\s+\S+|Midden\s+[IVX0-9]+|Cairn\s+Cluster)$/i.test(s);
    },

    /**
     * Returns true when two settlement names form a protected distinct-municipality neighbour pair.
     * @alias stadester_name_normaliser.isProtectedDistinctPair
     *
     * @param {string} arg0_name_a
     * @param {string} arg1_name_b
     *
     * @returns {boolean}
     */
    isProtectedDistinctPair (arg0_name_a, arg1_name_b) {
      //Convert from parameters
      let a = this.foldAscii(arg0_name_a);
      let b = this.foldAscii(arg1_name_b);

      //Guard clauses
      if (!a || !b || a === b) return false;

      //Function body
      let cfg = this.loadMetroSubdivisions();
      let pairs = (cfg && Array.isArray(cfg.protected_distinct_neighbours)) ? cfg.protected_distinct_neighbours : [];
      for (let i = 0; i < pairs.length; i++) {
        let p0 = pairs[i][0];
        let p1 = pairs[i][1];
        if ((a === p0 && b === p1) || (a === p1 && b === p0))
          return true;
      }

      //Return statement
      return false;
    },

    /**
     * Lazily loads `config/municipal_boundaries_global/manifest.json`.
     * @alias stadester_name_normaliser.loadGlobalBoundaryManifest
     *
     * @returns {Object|null}
     */
    loadGlobalBoundaryManifest () {
      //Function body
      if (this._cached_boundary_manifest !== undefined)
        return this._cached_boundary_manifest;

      let mf_path = (typeof __dirname !== "undefined") ?
        require("path").join(__dirname, "config", "municipal_boundaries_global", "manifest.json") : "";
      try {
        let fs_mod = require("fs");
        if (mf_path && fs_mod.existsSync(mf_path)) {
          this._cached_boundary_manifest = JSON.parse(fs_mod.readFileSync(mf_path, "utf8"));
        } else {
          this._cached_boundary_manifest = null;
        }
      } catch (e) {
        console.error("[stadester_name_normaliser] Failed to load global boundary manifest:", e);
        this._cached_boundary_manifest = null;
      }

      //Return statement
      return this._cached_boundary_manifest;
    },

    /**
     * Lazily loads a specific regional boundary shard from `config/municipal_boundaries_global/`.
     * @alias stadester_name_normaliser.loadGlobalBoundaryShard
     *
     * @param {string} arg0_file
     *
     * @returns {Object|null}
     */
    loadGlobalBoundaryShard (arg0_file) {
      //Convert from parameters
      let file_name = String(arg0_file || "");

      //Guard clauses
      if (!file_name) return null;
      if (this._cached_boundary_shards[file_name] !== undefined)
        return this._cached_boundary_shards[file_name];

      //Function body
      let sp = (typeof __dirname !== "undefined") ?
        require("path").join(__dirname, "config", "municipal_boundaries_global", file_name) : "";
      try {
        let fs_mod = require("fs");
        if (sp && fs_mod.existsSync(sp)) {
          this._cached_boundary_shards[file_name] = JSON.parse(fs_mod.readFileSync(sp, "utf8"));
        } else {
          this._cached_boundary_shards[file_name] = null;
        }
      } catch (e) {
        console.error(`[stadester_name_normaliser] Failed to load boundary shard ${file_name}:`, e);
        this._cached_boundary_shards[file_name] = null;
      }

      //Return statement
      return this._cached_boundary_shards[file_name];
    },

    /**
     * Lazily loads `config/historical_municipal_amalgamations.json5`.
     * @alias stadester_name_normaliser.loadHistoricalAmalgamations
     *
     * @returns {Object|null}
     */
    loadHistoricalAmalgamations () {
      //Function body
      if (this._cached_amalg_cfg !== undefined)
        return this._cached_amalg_cfg;

      let cfg_path = (typeof __dirname !== "undefined") ?
        require("path").join(__dirname, "config", "historical_municipal_amalgamations.json5") : "";
      try {
        let fs_mod = require("fs");
        let j5_mod = global.JSON5 || require("json5");
        if (cfg_path && fs_mod.existsSync(cfg_path)) {
          this._cached_amalg_cfg = j5_mod.parse(fs_mod.readFileSync(cfg_path, "utf8"));
        } else {
          this._cached_amalg_cfg = null;
        }
      } catch (e) {
        console.error("[stadester_name_normaliser] Failed to load historical_municipal_amalgamations.json5:", e);
        this._cached_amalg_cfg = null;
      }

      //Return statement
      return this._cached_amalg_cfg;
    },

    /**
     * Lazily loads `config/metropolitan_subdivisions.json5`.
     * @alias stadester_name_normaliser.loadMetroSubdivisions
     *
     * @returns {Object|null}
     */
    loadMetroSubdivisions () {
      //Function body
      if (this._cached_metro_cfg !== undefined)
        return this._cached_metro_cfg;

      let cfg_path = (typeof __dirname !== "undefined") ?
        require("path").join(__dirname, "config", "metropolitan_subdivisions.json5") : "";
      try {
        let fs_mod = require("fs");
        let j5_mod = global.JSON5 || require("json5");
        if (cfg_path && fs_mod.existsSync(cfg_path)) {
          this._cached_metro_cfg = j5_mod.parse(fs_mod.readFileSync(cfg_path, "utf8"));
        } else {
          this._cached_metro_cfg = null;
        }
      } catch (e) {
        console.error("[stadester_name_normaliser] Failed to load metropolitan_subdivisions.json5:", e);
        this._cached_metro_cfg = null;
      }

      //Return statement
      return this._cached_metro_cfg;
    },

    /**
     * Full deterministic name sanitisation: splits comma-joined alias lists, decodes haceks, strips statistical wrappers, and applies locale Title Case.
     * @alias stadester_name_normaliser.normaliseCityName
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     *
     * @returns {{ extra_aliases: Array<string>, name: string }}
     */
    normaliseCityName (arg0_name, arg1_country) {
      //Convert from parameters
      let country = String(arg1_country || "").trim();
      let raw = String(arg0_name || "").trim();

      //Guard clauses
      if (!raw) return { extra_aliases: [], name: "" };

      //Declare local instance variables
      let extra_aliases = [];
      let working = raw;

      //Function body
      working = this.decodeHtmlEntities(working);
      if (working.includes(",") && !/,\s*(?:Al|El|As|Ash|Ar|Az|Ad|An|At|Le|La|Les|L'|Los|Las|Il|Lo|De|Den|Het|Der|Die|Das|The)$/i.test(working)) {
        let parts = working.split(",").map(function (arg0_p) { return arg0_p.trim(); }).filter(Boolean);
        if (parts.length >= 2 && parts[0].length >= 2) {
          working = parts[0];
          for (let i = 1; i < parts.length; i++)
            if (parts[i].length >= 2) extra_aliases.push(parts[i]);
        }
      }

      working = working.replace(/\s*\(mod_[a-z0-9_]+\)\s*/gi, " ").trim();
      working = working.replace(/\bv\.d\.\s*/g, "vor der ").replace(/\ba\.d\.\s*/g, "an der ").replace(/\bi\.d\.OPf\.\s*/g, "in der Oberpfalz ");
      working = working.replace(/^(?:a|de)\s+(?=[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽŁŚŹŻ])/, "").trim();
      if (/^Brandeis Elbe\s*\+\s*Altbunzlau$/i.test(working))
        working = "Brandýs nad Labem-Stará Boleslav";
      else if (/\s+\+\s+/.test(working))
        working = working.split(/\s+\+\s+/)[0].trim();
      working = this.decodeHaceksAndQuotes(working, country);
      working = this.cleanStatisticalWrapper(working, country);
      working = this.toLocaleTitleCase(working);
      working = this.normaliseLeadingCasing(working);

      let c_low = this.normaliseCountryName(country);
      let w_low = working.toLowerCase();
      if ((c_low === "austria" || c_low === "austria and czechoslovakia") && w_low === "vienna") working = "Wien";
      else if (c_low === "germany" && (w_low === "munich" || w_low === "munchen" || w_low === "muenchen")) working = "München";
      else if (c_low === "germany" && w_low === "nuremberg") working = "Nürnberg";
      else if (c_low === "germany" && w_low === "cologne") working = "Köln";
      else if (c_low === "germany" && w_low === "dusseldorf") working = "Düsseldorf";
      else if (c_low === "germany" && w_low === "wurzburg") working = "Würzburg";
      else if (c_low === "germany" && w_low === "luneburg") working = "Lüneburg";
      else if (c_low === "germany" && w_low === "lunen") working = "Lünen";
      else if ((c_low === "czech republic" || c_low === "czechia" || c_low === "austria and czechoslovakia") && w_low === "prague") working = "Praha";
      else if (c_low === "poland" && w_low === "warsaw") working = "Warszawa";
      else if (c_low === "poland" && w_low === "cracow") working = "Kraków";
      else if (c_low === "poland" && w_low === "gorzow wielkopolski") working = "Gorzów Wielkopolski";
      else if (c_low === "poland" && w_low === "poznan") working = "Poznań";
      else if (c_low === "poland" && w_low === "wroclaw") working = "Wrocław";
      else if (c_low === "poland" && w_low === "miedzyrzecz") working = "Międzyrzecz";
      else if (c_low === "poland" && w_low === "wrzesnia") working = "Września";
      else if (c_low === "poland" && w_low === "srem") working = "Śrem";
      else if (c_low === "poland" && w_low === "koslin") working = "Köslin";
      else if (c_low === "poland" && w_low === "butow") working = "Bütow";
      else if (c_low === "italy" && w_low === "florence") working = "Firenze";
      else if (c_low === "italy" && w_low === "naples") working = "Napoli";
      else if (c_low === "italy" && w_low === "rome") working = "Roma";
      else if (c_low === "italy" && w_low === "venice") working = "Venezia";
      else if (c_low === "turkey" && w_low === "istanbul") working = "İstanbul";
      else if (c_low === "denmark" && w_low === "copenhagen") working = "København";

      //Return statement
      return { extra_aliases: extra_aliases, name: working };
    },

    /**
     * Normalises country strings to canonical lowercase names for boundary/subdivision matching.
     * @alias stadester_name_normaliser.normaliseCountryName
     *
     * @param {string} arg0_country
     *
     * @returns {string}
     */
    normaliseCountryName (arg0_country) {
      //Convert from parameters
      let c = this.foldAscii(arg0_country);

      //Return statement
      return COUNTRY_ALIASES[c] || c;
    },

    /**
     * Capitalises leading lowercase particles/articles (`al-`, `el-`, `les `, `the `) and strips leading slashes.
     * @alias stadester_name_normaliser.normaliseLeadingCasing
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    normaliseLeadingCasing (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return "";

      //Function body
      if (/^\/hei-\/khomas$/i.test(s)) return "Hei-Khomas";
      s = s.replace(/^\/+/, "").trim();
      s = s.replace(/^([a-z])([a-z'-]*)/, function (arg0_m, arg1_c, arg2_rest) {
        return arg1_c.toLocaleUpperCase("en-GB") + arg2_rest;
      });

      //Return statement
      return s;
    },

    /**
     * Resolves a Class 3 historically independent municipality later annexed at a documented `annexation_year`.
     * @alias stadester_name_normaliser.resolveHistoricalAmalgamation
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     * @param {Array<number>} [arg2_coords]
     *
     * @returns {{ annexation_year: number, parent_coords: Array<number>|null, parent_is_capital: boolean, parent_name: string }|null}
     */
    resolveHistoricalAmalgamation (arg0_name, arg1_country, arg2_coords) {
      //Convert from parameters
      let coords = Array.isArray(arg2_coords) ? arg2_coords : [];
      let country_low = this.normaliseCountryName(arg1_country);
      let lat = Number(coords[0]);
      let lng = Number(coords[1]);
      let raw = String(arg0_name || "").trim();

      //Guard clauses
      if (!raw) return null;

      //Function body
      let fold = this.foldAscii(raw.replace(/\s*\(mod_[a-z0-9_]+\)\s*/gi, " ").trim());
      let cfg = this.loadHistoricalAmalgamations();
      let list = (cfg && Array.isArray(cfg.amalgamations)) ? cfg.amalgamations : [];

      for (let i = 0; i < list.length; i++) {
        let item = list[i];
        if (!item) continue;
        if (country_low && this.normaliseCountryName(item.country) !== country_low) continue;
        let formers = Array.isArray(item.former_municipalities) ? item.former_municipalities : [];
        if (!formers.includes(fold)) continue;
        if (Number.isFinite(lat) && Number.isFinite(lng) && Array.isArray(item.parent_coords) && Number.isFinite(item.max_radius_km)) {
          if (this.haversineKm([lat, lng], item.parent_coords) > item.max_radius_km)
            continue;
        }
        return {
          annexation_year: Number(item.annexation_year),
          parent_coords: Array.isArray(item.parent_coords) ? item.parent_coords.slice() : null,
          parent_is_capital: Boolean(item.parent_is_capital),
          parent_name: item.parent_name
        };
      }

      //Return statement
      return null;
    },

    /**
     * Resolves `[lat, lng]` globally to its municipal polygon across all regional shards in `municipal_boundaries_global/`.
     * @alias stadester_name_normaliser.resolveMunicipalBoundary
     *
     * @param {number} arg0_lat
     * @param {number} arg1_lng
     * @param {string} [arg2_country]
     *
     * @returns {{ area_km2: number, boundary_scope: string, centroid: Array<number>, id: string, is_capital: boolean, name: string }|null}
     */
    resolveMunicipalBoundary (arg0_lat, arg1_lng, arg2_country) {
      //Convert from parameters
      let country_norm = this.normaliseCountryName(arg2_country);
      let lat = Number(arg0_lat);
      let lng = Number(arg1_lng);

      //Guard clauses
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (lat < -90.0 || lat > 90.0 || lng < -180.0 || lng > 180.0) return null;

      //Function body
      let mf = this.loadGlobalBoundaryManifest();
      if (!mf || !Array.isArray(mf.shards)) return null;

      let pointInRing = function (arg0_x, arg1_y, arg2_ring) {
        let inside = false;
        for (let i = 0, j = arg2_ring.length - 1; i < arg2_ring.length; j = i++) {
          let xi = arg2_ring[i][0];
          let yi = arg2_ring[i][1];
          let xj = arg2_ring[j][0];
          let yj = arg2_ring[j][1];
          let inter = ((yi > arg1_y) !== (yj > arg1_y)) &&
            (arg0_x < (xj - xi)*(arg1_y - yi)/((yj - yi) || 1e-12) + xi);
          if (inter) inside = !inside;
        }
        return inside;
      };

      for (let s = 0; s < mf.shards.length; s++) {
        let sh_meta = mf.shards[s];
        let bb = sh_meta.bbox;
        if (Array.isArray(bb) && bb.length >= 4) {
          if (lat < bb[0] || lat > bb[2] || lng < bb[1] || lng > bb[3]) continue;
        }
        let idx_obj = this.loadGlobalBoundaryShard(sh_meta.file);
        if (!idx_obj || !Array.isArray(idx_obj.municipalities) || !idx_obj.grid) continue;

        let step = idx_obj.grid_step || 0.25;
        let gy = Math.floor(lat/step);
        let gx = Math.floor(lng/step);
        let cand_indices = idx_obj.grid[`${gy},${gx}`];
        if (!Array.isArray(cand_indices) || cand_indices.length === 0) continue;

        for (let c = 0; c < cand_indices.length; c++) {
          let m = idx_obj.municipalities[cand_indices[c]];
          if (!m || !m.bbox) continue;
          if (country_norm && this.normaliseCountryName(m.country) !== country_norm) continue;
          if (lng < m.bbox[0] || lng > m.bbox[2] || lat < m.bbox[1] || lat > m.bbox[3]) continue;
          for (let p = 0; p < m.rings.length; p++) {
            let outer = m.rings[p][0];
            if (outer && outer.length >= 3 && pointInRing(lng, lat, outer)) {
              return {
                area_km2: Number(m.area_km2 || 0),
                boundary_scope: m.boundary_scope || "urban_city_proper",
                centroid: m.centroid,
                id: m.id,
                is_capital: Boolean(m.is_capital),
                name: m.name
              };
            }
          }
        }
      }

      //Return statement
      return null;
    },

    /**
     * Resolves a Class 2 pure intra-municipal subdivision to its canonical parent municipality.
     * @alias stadester_name_normaliser.resolveParentMunicipality
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     * @param {Array<number>} [arg2_coords]
     *
     * @returns {{ effective_from_year: number|null, is_capital_override: boolean, parent_coords: Array<number>|null, parent_name: string }|null}
     */
    resolveParentMunicipality (arg0_name, arg1_country, arg2_coords) {
      //Convert from parameters
      let coords = Array.isArray(arg2_coords) ? arg2_coords : [];
      let country_low = this.normaliseCountryName(arg1_country);
      let lat = Number(coords[0]);
      let lng = Number(coords[1]);
      let raw = String(arg0_name || "").trim();

      //Guard clauses
      if (!raw) return null;

      //Function body
      let fold = this.foldAscii(raw.replace(/\s*\(mod_[a-z0-9_]+\)\s*/gi, " ").trim());
      let cfg = this.loadMetroSubdivisions();
      let parents_map = (cfg && cfg.intra_municipal_parents) ? cfg.intra_municipal_parents : {};
      let c_parents = parents_map[country_low];

      if (c_parents) {
        let p_keys = Object.keys(c_parents);
        for (let i = 0; i < p_keys.length; i++) {
          let p_key = p_keys[i];
          let p_obj = c_parents[p_key];
          let dists = Array.isArray(p_obj.districts) ? p_obj.districts : [];
          let matched_dist = dists.includes(fold) ||
            (p_key === "skopje" && country_low === "north macedonia" && fold.startsWith("skopje - ")) ||
            (p_key === "paris" && country_low === "france" && /^paris\s+\d{1,2}(?:e|er|eme)?\b/i.test(fold)) ||
            (p_key === "lyon" && country_low === "france" && /^lyon\s+\d{1,2}(?:e|er|eme)?\b/i.test(fold)) ||
            (p_key === "marseille" && country_low === "france" && /^marseille\s+\d{1,2}(?:e|er|eme)?\b/i.test(fold)) ||
            (p_key === "berlin" && country_low === "germany" && /^berlin[\s-]/i.test(fold)) ||
            (p_key === "hamburg" && country_low === "germany" && /^(?:hamburg|altona)[\s-]/i.test(fold)) ||
            (p_key === "budapest" && country_low === "hungary" && /^csepel[\s-]/i.test(fold));

          if (!matched_dist) continue;
          if (Number.isFinite(lat) && Number.isFinite(lng) && Array.isArray(p_obj.coords) && Number.isFinite(p_obj.max_radius_km)) {
            if (this.haversineKm([lat, lng], p_obj.coords) > p_obj.max_radius_km)
              continue;
          }
          return {
            effective_from_year: Number.isFinite(Number(p_obj.effective_from_year)) ? Number(p_obj.effective_from_year) : null,
            is_capital_override: Boolean(p_obj.is_capital),
            parent_coords: Array.isArray(p_obj.coords) ? p_obj.coords.slice() : null,
            parent_name: p_obj.canonical_name
          };
        }
      }

      //Return statement
      return null;
    },

    /**
     * Returns the earliest legal unification year for an amalgamated parent city (e.g. Budapest 1873, Wuhan 1949), or null.
     * @alias stadester_name_normaliser.resolveAmalgamationParentFloor
     *
     * @param {string} arg0_name
     * @param {string} [arg1_country]
     *
     * @returns {number|null}
     */
    resolveAmalgamationParentFloor (arg0_name, arg1_country) {
      //Convert from parameters
      let country_low = this.normaliseCountryName(arg1_country);
      let fold = this.foldAscii(arg0_name);

      //Guard clauses
      if (!fold) return null;

      //Function body
      let cfg = this.loadHistoricalAmalgamations();
      let list = (cfg && Array.isArray(cfg.amalgamations)) ? cfg.amalgamations : [];
      let min_yr = Infinity;
      for (let i = 0; i < list.length; i++) {
        let item = list[i];
        if (country_low && this.normaliseCountryName(item.country) !== country_low) continue;
        if (this.foldAscii(item.parent_name) === fold && Number.isFinite(Number(item.parent_creation_year))) {
          if (Number(item.parent_creation_year) < min_yr) min_yr = Number(item.parent_creation_year);
        }
      }

      //Return statement
      return Number.isFinite(min_yr) ? min_yr : null;
    },

    /**
     * Converts ALL-UPPERCASE or all-lowercase names into locale-aware Title Case, preserving Roman numerals and particles.
     * @alias stadester_name_normaliser.toLocaleTitleCase
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    toLocaleTitleCase (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s) return "";

      //Function body
      let letters = s.replace(/[^A-Za-zÀ-ÖØ-öø-žĀ-ɏ]/g, "");
      if (letters.length < 3) return s;

      let is_all_upper = (letters === letters.toLocaleUpperCase("en-GB") && letters !== letters.toLocaleLowerCase("en-GB"));
      let is_all_lower = (letters === letters.toLocaleLowerCase("en-GB") && letters !== letters.toLocaleUpperCase("en-GB"));
      if (!is_all_upper && !is_all_lower) return s;

      if (is_all_upper && ROMAN_NUMERALS_RE.test(s)) return s;

      let low_special = this.foldAscii(s);
      if (low_special === "karadeniz eregli") return "Karadeniz Ereğli";
      if (low_special === "katerini") return "Kateríni";

      let tokens = s.split(/(\s+|-)/);
      let word_idx = 0;
      let out = [];

      for (let i = 0; i < tokens.length; i++) {
        let tok = tokens[i];
        if (!tok || /^\s+$/.test(tok) || tok === "-") {
          out.push(tok);
          continue;
        }
        if (is_all_upper && ROMAN_NUMERALS_RE.test(tok) && word_idx > 0) {
          out.push(tok);
          word_idx++;
          continue;
        }
        let low_tok = tok.toLocaleLowerCase("en-GB");
        if (word_idx > 0 && LOWERCASE_PARTICLES.has(low_tok)) {
          out.push(low_tok);
        } else {
          let first_char = low_tok.charAt(0).toLocaleUpperCase("en-GB");
          out.push(first_char + low_tok.slice(1));
        }
        word_idx++;
      }

      //Return statement
      return out.join("");
    }
  };

  if (typeof global !== "undefined")
    global.stadester_name_normaliser = stadester_name_normaliser;
  if (typeof module !== "undefined" && module.exports)
    module.exports = { stadester_name_normaliser: stadester_name_normaliser };
}
