//Import modules
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

let { viscount_audit_utils } = require("../../../.agents/skills/population-regional-study/scripts/viscount_audit_utils");
let { viscount_entity_audit } = require("../../../.agents/skills/population-regional-study/scripts/viscount_entity_and_continuity_audit");

//Initialise functions
{
  let SVEA_ROOT = path.resolve(__dirname, "../../..");
  let DATAVIEW_ROOT = path.resolve(SVEA_ROOT, "../Project 1436 - Dataview");
  let VISU_DIR = path.join(SVEA_ROOT, "histmap/5.data_visualisation/stadester/stadester_2.0");
  let TRANS_DIR = path.join(SVEA_ROOT, "histmap/3.data_transform/population_Stadester.transform/stadester");
  let DV_DIR = path.join(DATAVIEW_ROOT, "data/stadester/stadester_2.0");
  let META_DIR = path.join(DV_DIR, "city_metadata");
  let META_MONO = path.join(DV_DIR, "city_metadata.json");
  let REPORT_DIR = path.join(SVEA_ROOT, "tests/toponymy_nonlatin_audit");

  //Explicit verified Macedonian Cyrillic -> Latin Extended transliteration map (official Macedonian Latin Extended)
  let MACEDONIAN_CYRILLIC_MAP = {
    "Ѓорче Петров": "Gjorče Petrov",
    "Јегуновце": "Jegunovce",
    "Јурумлери": "Jurumleri",
    "Арачиново": "Aračinovo",
    "Берово": "Berovo",
    "Битола": "Bitola",
    "Богданци": "Bogdanci",
    "Боговиње": "Bogovinje",
    "Босилово": "Bosilovo",
    "Брвеница": "Brvenica",
    "Валандово": "Valandovo",
    "Василево": "Vasilevo",
    "Вевчани": "Vevčani",
    "Велес": "Veles",
    "Виница": "Vinica",
    "Врапчиште": "Vrapčište",
    "Гази Баба": "Gazi Baba",
    "Гевгелија": "Gevgelija",
    "Гостивар": "Gostivar",
    "Градско": "Gradsko",
    "Дебар": "Debar",
    "Дебрца": "Debarca",
    "Делчево": "Delčevo",
    "Демир Капија": "Demir Kapija",
    "Демир Хисар": "Demir Hisar",
    "Дојран": "Dojran",
    "Долнени": "Dolneni",
    "Желино": "Želino",
    "Зелениково": "Zelenikovo",
    "Зрновци": "Zrnovci",
    "Идризово": "Idrizovo",
    "Илинден": "Ilinden",
    "Кавадарци": "Kavadarci",
    "Карбинци": "Karbinci",
    "Карпош": "Karpoš",
    "Кичево": "Kičevo",
    "Конче": "Konče",
    "Кочани": "Kočani",
    "Кратово": "Kratovo",
    "Крива Паланка": "Kriva Palanka",
    "Кривогаштани": "Krivogaštani",
    "Крушево": "Kruševo",
    "Куманово": "Kumanovo",
    "Липково": "Lipkovo",
    "Лозово": "Lozovo",
    "Маврово и Ростуше": "Mavrovo i Rostuše",
    "Македонска Каменица": "Makedonska Kamenica",
    "Македонски Брод": "Makedonski Brod",
    "Могила": "Mogila",
    "Неготино": "Negotino",
    "Новаци": "Novaci",
    "Ново Село": "Novo Selo",
    "Охрид": "Ohrid",
    "Петровец": "Petrovec",
    "Пехчево": "Pehčevo",
    "Пласница": "Plasnica",
    "Прилеп": "Prilep",
    "Пробиштип": "Probištip",
    "Радовиш": "Radoviš",
    "Ранковце": "Rankovce",
    "Ресен": "Resen",
    "Росоман": "Rosoman",
    "Сарај": "Saraj",
    "Свети Николе": "Sveti Nikole",
    "Слупчане": "Slupčane",
    "Старо Нагоричане": "Staro Nagoričane",
    "Струга": "Struga",
    "Струмица": "Strumica",
    "Студеничани": "Studeničani",
    "Теарце": "Tearce",
    "Тетово": "Tetovo",
    "Центар Жупа": "Centar Župa",
    "Чашка": "Čaška",
    "Чешиново - Облешево": "Češinovo-Obleševo",
    "Чучер - Сандево": "Čučer-Sandevo",
    "Штип": "Štip"
  };

  //Explicit verified repairs keyed by exact settlement key across Stadestér shards and city_metadata
  let EXPLICIT_KEY_REPAIRS = {
    "121-01 (Rangracancha 1)-Peru": { name: "Rangracancha", preserve_old_alias: false },
    "149-01 (Antacocha 4)-Peru": { name: "Antacocha", preserve_old_alias: false },
    "166-01 (Pishcahuasi 2)-Peru": { name: "Pishcahuasi", preserve_old_alias: false },
    "170-01 (Mamallihuasi)-Peru": { name: "Mamallihuasi", preserve_old_alias: false },
    "178-01 (Senegayocc)-Peru": { name: "Senegayocc", preserve_old_alias: false },
    "192-01 (Huaitapampa)-Peru": { name: "Huaitapampa", preserve_old_alias: false },
    "30 лет Казахстана-Kazakhstan": { name: "30 let Kazakhstana", preserve_old_alias: true },
    "96-01-01 (Corral Dos Puntos)-Peru": { name: "Corral Dos Puntos", preserve_old_alias: false },
    "Baoandapos;an-China": { name: "Bao'an", preserve_old_alias: false },
    "Copenhagen-Scandinavia": { name: "København", preserve_old_alias: true },
    "Dru≈æetià-Bodnjik-Serbia": { name: "Družetić – Bodnjik", preserve_old_alias: false },
    "EiÅ‹i-Sudan": { name: "Eiŋi", preserve_old_alias: false },
    "Fenwayâ€“Kenmore-Massachusetts": { name: "Fenway–Kenmore", preserve_old_alias: false },
    "Fragmento Terminal do Sambaqui da Praia do Cal-Brazil": { name: "Praia do Cal", preserve_old_alias: false },
    "Gradi≈°àe nad De≈°nom-Slovenia": { name: "Gradišče nad Dešnom", preserve_old_alias: false },
    "Huo 𤏪 pu-China": { extra_aliases: ["火𤏪鋪"], name: "Huo lao pu", preserve_old_alias: false },
    "Hōng-phīⁿ-thâu-Taiwan": { name: "Hōng-phīn-thâu", preserve_old_alias: false },
    "H√¢rsova-Romania": { name: "Hârșova", preserve_old_alias: false },
    "H√≥dmezàv√°s√°rhely-Kotacpart-Hungary": { name: "Hódmezővásárhely-Kotacpart", preserve_old_alias: false },
    "Jing Zhou（sunwu）_Middle-China": { extra_aliases: ["荆州（孙吴）"], name: "Jingzhou", preserve_old_alias: false },
    "Lujiang Jun（cao）-China": { extra_aliases: ["Lujiang", "庐江郡（曹）"], name: "Anfeng", preserve_old_alias: false },
    "Maandapos;anshan-China": { name: "Ma'anshan", preserve_old_alias: false },
    "Novi Perkovci ‚Äì Kràavina-Croatia": { name: "Novi Perkovci – Krčevina", preserve_old_alias: false },
    "Pi'yang-China": { name: "Piyang", preserve_old_alias: false },
    "Piandapos;yang-China": { name: "Piyang", preserve_old_alias: false },
    "Podgoraà ‚Äì Ra≈æi≈°te-Croatia": { name: "Podgorač – Ražište", preserve_old_alias: false },
    "Rolighets-√òdegården-Norway": { name: "Rolighets-Ødegården", preserve_old_alias: false },
    "Saint-Germain-la-RiviÔøΩre-France": { name: "Saint-Germain-la-Rivière", preserve_old_alias: false },
    "Shiyāᵓ-Oman": { name: "Shiyā'", preserve_old_alias: false },
    "Spring Hillâ€“City View (Pittsburgh)-Pennsylvania": { name: "Spring Hill–City View", preserve_old_alias: false },
    "Sundfj√¶ra midtre_Melkøya_Mesofelt-Norway": { name: "Sundfjæra midtre", preserve_old_alias: false },
    "Sundfj√¶ra nedre_Melkøya_Keramikk-Norway": { name: "Sundfjæra nedre", preserve_old_alias: false },
    "Sørvikv√•gen-Norway": { name: "Sørvikvågen", preserve_old_alias: false },
    "S√¶veli søndre-Norway": { name: "Sæveli søndre", preserve_old_alias: false },
    "Tat῾ev-Azerbaijan": { name: "Tatev", preserve_old_alias: false },
    "Toma≈°anci ‚Äì Palaàa-Croatia": { name: "Tomašanci – Palača", preserve_old_alias: false },
    "Turni≈°àe-Gorice-Slovenia": { name: "Turnišče-Gorice", preserve_old_alias: false },
    "Turni≈°àe-Kalinovnjek-Slovenia": { name: "Turnišče-Kalinovnjek", preserve_old_alias: false },
    "Turni≈°àe-Slovenia": { name: "Turnišče", preserve_old_alias: false },
    "Umm al-Māᵓ-Qatar": { name: "Umm al-Mā'", preserve_old_alias: false },
    "àakovaàki Selci ‚Äì Pajtenica-Croatia": { name: "Đakovački Selci – Pajtenica", preserve_old_alias: false },
    "àate≈æ-Sredno polje-Slovenia": { name: "Čatež – Srednje Polje", preserve_old_alias: false },
    "àista Mala ‚Äì Veli≈°tak-Croatia": { name: "Čista Mala – Velištak", preserve_old_alias: false },
    "Акалова-Belarus": { name: "Akalava", preserve_old_alias: true },
    "Гарэлец-Belarus": { name: "Hareliets", preserve_old_alias: true },
    "Дојран-North Macedonia": { name: "Dojran", preserve_old_alias: true },
    "Крывіцкі пасялковы савет-Belarus": { name: "Kryvichy", preserve_old_alias: true },
    "Курск-Russia": { name: "Kursk", preserve_old_alias: true },
    "Уша (Бярэзінскі раён)-Belarus": { name: "Usha", preserve_old_alias: true },
    "चैत्यगृह-India": { extra_aliases: ["Bhaja Chaitya", "चैत्यगृह"], name: "Bhaja", preserve_old_alias: false },
    "दन्तेश्वरी माता मंदिर द्वार-India": { extra_aliases: ["दन्तेश्वरी माता मंदिर द्वार"], name: "Danteshwari", preserve_old_alias: false },
    "বুনো রামনাথের ভিটা-India": { extra_aliases: ["বুনো রামনাথের ভিটা"], name: "Buno Ramnather Bhita", preserve_old_alias: false },
    "হোসেনপুর-Bangladesh": { name: "Hossainpur", preserve_old_alias: true },
    "№ I Biyi Kabud Push-Uzbekistan": { name: "I Biyi Kabud Push", preserve_old_alias: false },
    "大覚寺山古墳-Japan": { extra_aliases: ["大覚寺山古墳"], name: "Daikakujisan", preserve_old_alias: false },
    "宿寺山古墳-Japan": { extra_aliases: ["宿寺山古墳"], name: "Shukuterayama", preserve_old_alias: false },
    "山王寺大桝塚古墳-Japan": { extra_aliases: ["山王寺大桝塚古墳"], name: "Sannōji Ōmasuzuka", preserve_old_alias: false },
    "√Örum øvre-Norway": { name: "Årum øvre", preserve_old_alias: false },
    "≈Ωukoviàka Peàina-Bosnia and Herzegovina": { name: "Žukovička Pećina", preserve_old_alias: false },
    "（、）-Taiwan": { name: "Badouzi", preserve_old_alias: false }
  };

  //Non-discrete intra-municipal district & regional agglomeration to remove from both Stadestér & city_metadata
  let SHARD_AND_META_DELETE_KEYS = new Set([
    "Брянско-Людиновская агломерация-Russia",
    "Володарский район-Russia"
  ]);

  //Orphaned city_metadata-only duplicates / non-settlement stubs already absent from Stadestér 2.0 shards
  let META_ONLY_ORPHAN_DELETE_KEYS = new Set([
    "Skj√¶rvika øvre_S30-Norway",
    "Sundfj√¶ra midtre_Melkøya_Tuft 6-Norway",
    "Sundfj√¶ra nedre_Melkøya_S15-Norway",
    "Изборск-Russia",
    "Клушино-Russia",
    "Санаторий «Красный Вал»-Russia"
  ]);

  //Exact clean replacements for known mojibake/backtick/apostrophe-hacek aliases in other_names
  let EXACT_ALIAS_REPAIRS = {
    "'Cu'cer-Sandevo": "Čučer-Sandevo",
    "Baoandapos;an": "Bao'an",
    "Bryanâ€“College Station": "Bryan–College Station",
    "Bölcske-VörösgyÃ\u00adr": "Bölcske-Vörösgyír",
    "BükkszentlÃ¡szlÃ³": "Bükkszentlászló",
    "C√¢rcea - Viaduct": "Cârcea - Viaduct",
    "Fenwayâ€“Kenmore": "Fenway–Kenmore",
    "ForÃªt des Potées": "Forêt des Potées",
    "Gornja Tuzla ‚Äì Safetova Ba≈°àa": "Gornja Tuzla – Safetova Bašča",
    "He`nan": "Henan",
    "Høybukt S√ò": "Høybukt SØ",
    "KjeldbÃ¦kgård": "Kjeldbækgård",
    "Ko`sedary": "Košedary",
    "Kun`'cevo": "Kunčevo",
    "Kupi`ski": "Kupiški",
    "Ma'den Ijafen'": "Ma'den Ijafen",
    "Maandapos;anshan": "Ma'anshan",
    "Mo`zeiki": "Možeiki",
    "Mufurudzi South - Ruanga'": "Mufurudzi South - Ruanga",
    "NovÃ½ Å aldorf": "Nový Šaldorf",
    "O`smjany": "Ošmjany",
    "P`yatnychany": "P'yatnychany",
    "Piandapos;yang": "",
    "Plantation Site'": "Plantation Site",
    "Poneve`z": "Ponevež",
    "Raki`ski": "Rakiški",
    "Spring Hillâ€“City View (Pittsburgh)": "Spring Hill–City View",
    "Spring Hillâ€City View (Pittsburgh)": "Spring Hill–City View",
    "SzigetszentmiklÃ³s-Felsö-Ãœrge-hegi dülö": "Szigetszentmiklós-Felsö-Ürge-hegi dülö",
    "SÃ£o JuliÃ£o": "São Julião",
    "S√Ö‚Äöawsko Wielkie": "Sławsko Wielkie",
    "Tai`an Zhou": "Tai'an Zhou",
    "Temir 'Can 'Sura": "Temir-Khan-Shura",
    "Temir `'Can `'Sura": "Temir-Khan-Shura",
    "Toma`sov": "Tomašov",
    "Tu`'sino": "Tušino",
    "Turni≈°àe": "Turnišče",
    "`Sadov": "Šadov",
    "`Saki": "Šaki",
    "Ã–llsjö": "Öllsjö",
    "√Öshaugen": "Åshaugen",
    "√Östøl√•n√¶/√Östølvatnet": "Åstølånæ",
    "（、）": ""
  };

  let FOREIGN_SCRIPT_RE = /[\u0400-\u04FF\u0600-\u06FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
  let NON_LATIN_CANONICAL_RE = /(?:[\u0370-\u03B7\u03B9-\u03FF]|[\u0370-\u03FF]{2,}|[\u0400-\u052F\u0530-\u058F\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u0DFF\u0E00-\u10FF\u1200-\u137F\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF\u1D53\u1FFE\u2116\u221A\u2248\u2265]|\uD850\uDFEA)/;

  let stadester_toponymy_repair = {
    /**
     * Atomically writes a UTF-8 file via temporary sibling rename.
     * @alias stadester_toponymy_repair.atomicWriteSync
     *
     * @param {string} arg0_filepath
     * @param {string} arg1_content
     */
    atomicWriteSync (arg0_filepath, arg1_content) {
      //Convert from parameters
      let content = String(arg1_content);
      let filepath = String(arg0_filepath);

      //Declare local instance variables
      let tmp_path = `${filepath}.${process.pid}.${Date.now()}.tmp`;

      //Function body
      fs.writeFileSync(tmp_path, content, "utf8");
      fs.renameSync(tmp_path, filepath);
    },


    /**
     * Cleans HTML entities, stray quotes, mojibake, and apostrophe-haceks from an alias or canonical string.
     * @alias stadester_toponymy_repair.cleanStringValue
     *
     * @param {string} arg0_value
     * @param {boolean} [arg1_strip_quotes=true]
     *
     * @returns {string}
     */
    cleanStringValue (arg0_value, arg1_strip_quotes) {
      //Convert from parameters
      let strip_quotes = (arg1_strip_quotes !== undefined) ? Boolean(arg1_strip_quotes) : true;
      let val = String(arg0_value || "").trim();

      //Guard clauses
      if (!val) return "";

      //Function body
      if (Object.prototype.hasOwnProperty.call(EXACT_ALIAS_REPAIRS, val))
        return EXACT_ALIAS_REPAIRS[val];

      //Decode HTML/XML entities (strict semicolon for andapos; so real words like Bharandaposi are never altered)
      let had_apos_entity_wrapper = /^&apos;|^'[^']*?&apos;?$|&apos;?$/i.test(val);
      val = val
        .replace(/&apos;?/gi, "'")
        .replace(/&#39;?/g, "'")
        .replace(/andapos;/gi, "'")
        .replace(/&nbsp;?/gi, " ")
        .replace(/&amp;?/gi, "&")
        .replace(/&quot;?/gi, "\"")
        .replace(/HÃ¸jris/g, "Højris")
        .replace(/â€“/g, "–")
        .replace(/â€”/g, "—")
        .replace(/â€™/g, "'")
        .replace(/â€(?=[A-Za-z])/g, "–");

      //Strip unmatched/embedded double quotes in non-Hebrew strings
      if (strip_quotes && !/[\u0590-\u05FF]/.test(val)) {
        val = val.replace(/["\u201C\u201D]/g, "");
      }

      //Strip backticks when remaining
      if (val.includes("`")) {
        val = val
          .replace(/`C/g, "Č").replace(/`c/g, "č")
          .replace(/`S/g, "Š").replace(/`s/g, "š")
          .replace(/`Z/g, "Ž").replace(/`z/g, "ž")
          .replace(/`R/g, "Ř").replace(/`r/g, "ř")
          .replace(/`/g, "'");
      }

      //Trim stray enclosing quotes ONLY when decoded from &apos; wrappers
      if (had_apos_entity_wrapper && /^'.*'$/.test(val) && val.length >= 3 && !/^'s-/i.test(val))
        val = val.slice(1, -1).trim();

      val = val.replace(/\s+/g, " ").trim();

      //Return statement
      return val;
    },


    /**
     * Cleans and splits a single `other_names` array entry into zero or more clean aliases.
     * @alias stadester_toponymy_repair.cleanOtherNameEntry
     *
     * @param {string} arg0_raw
     * @param {string} arg1_country
     * @param {Array<number>} arg2_coords_lng_lat
     * @param {Object} arg3_profiles
     *
     * @returns {Array<string>}
     */
    cleanOtherNameEntry (arg0_raw, arg1_country, arg2_coords_lng_lat, arg3_profiles) {
      //Convert from parameters
      let coords = Array.isArray(arg2_coords_lng_lat) ? arg2_coords_lng_lat : [];
      let country = String(arg1_country || "").trim();
      let profiles = arg3_profiles;
      let raw = String(arg0_raw || "").trim();

      //Guard clauses
      if (!raw) return [];

      //Function body
      let cleaned = this.cleanStringValue(raw, true);
      if (!cleaned) return [];

      //Split semicolon-joined aliases and discard survey site suffixes (`; site: 15`, `; 41EP791`)
      let parts = cleaned.includes(";") ? cleaned.split(";") : [cleaned];
      let is_latin_only = Boolean(
        country &&
        coords.length >= 2 &&
        Number.isFinite(Number(coords[0])) &&
        Number.isFinite(Number(coords[1])) &&
        viscount_entity_audit.isLatinScriptOnlyCountry(country, [Number(coords[1]), Number(coords[0])], profiles)
      );
      let out = [];

      for (let i = 0; i < parts.length; i++) {
        let p = this.cleanStringValue(parts[i], true);
        if (!p) continue;
        if (/^site:\s*/i.test(p)) continue;
        if (/^\d{1,3}[A-Z]{2}\d{2,5}$/.test(p)) continue;
        if (is_latin_only && FOREIGN_SCRIPT_RE.test(p)) continue;
        if (/[\u221A\u2248]|ÔøΩ|‚Ä|Ã[\x80-\xBF]|Å[\x80-\xBF]/.test(p)) continue;
        out.push(p);
      }

      //Return statement
      return out;
    },


    /**
     * Resolves canonical Latin Extended name for a settlement key/name pair using explicit maps,
     * Macedonian Cyrillic transliteration, and existing clean Stadestér shard names.
     * @alias stadester_toponymy_repair.resolveTargetName
     *
     * @param {string} arg0_key
     * @param {string} arg1_current_name
     * @param {Map<string, string>} arg2_stadester_clean_names
     *
     * @returns {{ extra_aliases: Array<string>, name: string, preserve_old_alias: boolean }|null}
     */
    resolveTargetName (arg0_key, arg1_current_name, arg2_stadester_clean_names) {
      //Convert from parameters
      let cur = String(arg1_current_name || "").trim();
      let key = String(arg0_key || "").trim();
      let st_clean = arg2_stadester_clean_names;

      //Function body
      if (Object.prototype.hasOwnProperty.call(EXPLICIT_KEY_REPAIRS, key) && EXPLICIT_KEY_REPAIRS[key]) {
        let r = EXPLICIT_KEY_REPAIRS[key];
        return {
          extra_aliases: Array.isArray(r.extra_aliases) ? r.extra_aliases.slice() : [],
          name: r.name,
          preserve_old_alias: Boolean(r.preserve_old_alias)
        };
      }

      if (Object.prototype.hasOwnProperty.call(MACEDONIAN_CYRILLIC_MAP, cur)) {
        return {
          extra_aliases: [],
          name: MACEDONIAN_CYRILLIC_MAP[cur],
          preserve_old_alias: true
        };
      }

      //Check Macedonian Cyrillic key prefix if cur was partially romanised with typo (e.g. Дојран -> Doran)
      let key_base = key.replace(/-North Macedonia$/, "").replace(/\s*\(mod_north_mace\)$/, "").trim();
      if (Object.prototype.hasOwnProperty.call(MACEDONIAN_CYRILLIC_MAP, key_base) && NON_LATIN_CANONICAL_RE.test(cur)) {
        return {
          extra_aliases: [],
          name: MACEDONIAN_CYRILLIC_MAP[key_base],
          preserve_old_alias: true
        };
      }

      //If current name has non-Latin glyphs (e.g. 06_castle Kanji in city_metadata) and Stadestér shard already has clean Latin name
      if (NON_LATIN_CANONICAL_RE.test(cur) && st_clean && st_clean.has(key)) {
        let candidate = st_clean.get(key);
        if (candidate && !NON_LATIN_CANONICAL_RE.test(candidate)) {
          return {
            extra_aliases: [],
            name: candidate,
            preserve_old_alias: !/[\u221A\u2248]|ÔøΩ|‚Ä|（、）/.test(cur)
          };
        }
      }

      //Return statement
      return null;
    },


    /**
     * Strips archaeological period parenthetical tags (`(Iron Age)`, `(Late Bronze Age)`, etc.) from canonical names.
     * @alias stadester_toponymy_repair.stripArchaeologicalParenthetical
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    stripArchaeologicalParenthetical (arg0_name) {
      //Convert from parameters
      let s = String(arg0_name || "").trim();

      //Guard clauses
      if (!s || !s.includes("(")) return s;

      //Function body
      let stripped = s.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();

      //Return statement
      return stripped || s;
    },


    /**
     * Runs the full structural toponymy repair across Stadestér 2.0 (3-way mirror),
     * partitioned Dataview `city_metadata/`, and monolithic `city_metadata.json`.
     * @alias stadester_toponymy_repair.run
     *
     * @param {Object} [arg0_options]
     *  @param {boolean} [arg0_options.apply=false]
     *
     * @returns {Object}
     */
    run (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Initialise options
      let apply_mode = Boolean(options.apply);

      //Declare local instance variables
      let profiles = viscount_audit_utils.loadSkillProfiles(SVEA_ROOT);
      let shard_files = fs.readdirSync(VISU_DIR).filter(function (arg0_f) {
        return /^\d+_.*\.json$/.test(arg0_f);
      }).sort();
      let st_clean_names = new Map();
      let stats = {
        apply_mode: apply_mode,
        cm_bad_dates_fixed: 0,
        cm_deleted_entries: 0,
        cm_dup_other_removed: 0,
        cm_files_modified: 0,
        cm_hist_repaired: 0,
        cm_names_repaired: 0,
        cm_other_cleaned: 0,
        cm_paren_stripped: 0,
        mono_deleted_entries: 0,
        mono_repaired_entries: 0,
        shard_deleted_entries: 0,
        shard_files_modified: 0,
        shard_names_repaired: 0,
        shard_other_cleaned: 0,
        total_settlements_after: 0
      };
      let changes_log = {
        cm_deleted: [],
        cm_renamed: [],
        shard_deleted: [],
        shard_renamed: []
      };

      //Pass 1: Read & repair Stadestér 2.0 shards (3-way mirror if --apply)
      let region_counts = {};
      let shard_entry_counts = {};

      for (let i = 0; i < shard_files.length; i++) {
        let fn = shard_files[i];
        let full_p = path.join(VISU_DIR, fn);
        let data = JSON.parse(fs.readFileSync(full_p, "utf8"));
        let dirty = false;

        let keys = Object.keys(data);
        for (let x = 0; x < keys.length; x++) {
          let k = keys[x];
          let city = data[k];
          if (!city || typeof city !== "object") continue;

          if (SHARD_AND_META_DELETE_KEYS.has(k)) {
            changes_log.shard_deleted.push({ key: k, name: city.name, shard: fn });
            delete data[k];
            stats.shard_deleted_entries++;
            dirty = true;
            continue;
          }

          let cur_name = String(city.name || "").trim();
          let target = this.resolveTargetName(k, cur_name, null);
          let next_name = cur_name;
          let extra_aliases = [];
          let preserve_old = false;

          if (target) {
            next_name = target.name;
            extra_aliases = target.extra_aliases || [];
            preserve_old = target.preserve_old_alias;
          } else {
            let cleaned_nm = this.cleanStringValue(cur_name, true);
            if (cleaned_nm && cleaned_nm !== cur_name) next_name = cleaned_nm;
          }

          if (next_name !== cur_name) {
            changes_log.shard_renamed.push({ after: next_name, before: cur_name, key: k, shard: fn });
            city.name = next_name;
            if (!Array.isArray(city.other_names)) city.other_names = [];
            if (preserve_old && cur_name && !city.other_names.includes(cur_name))
              city.other_names.push(cur_name);
            for (let e_i = 0; e_i < extra_aliases.length; e_i++) {
              if (extra_aliases[e_i] && !city.other_names.includes(extra_aliases[e_i]))
                city.other_names.push(extra_aliases[e_i]);
            }
            stats.shard_names_repaired++;
            dirty = true;
          }

          if (Array.isArray(city.other_names) && city.other_names.includes("（、）")) dirty = true;

          //Clean corrupted mojibake / HTML entities in shard other_names when touching renamed records
          if (dirty && Array.isArray(city.other_names)) {
            let new_on = [];
            let seen_on = new Set([String(city.name || "").toLowerCase()]);
            for (let o_i = 0; o_i < city.other_names.length; o_i++) {
              let orig = String(city.other_names[o_i] || "").trim();
              let cl = this.cleanStringValue(orig, true);
              if (!cl || /[\u221A\u2248]|ÔøΩ|‚Ä|（、）/.test(cl)) continue;
              let low = cl.toLowerCase();
              if (!seen_on.has(low)) {
                seen_on.add(low);
                new_on.push(cl);
              }
            }
            if (JSON.stringify(new_on) !== JSON.stringify(city.other_names)) {
              city.other_names = new_on;
              stats.shard_other_cleaned++;
            }
          }

          if (city.name && !NON_LATIN_CANONICAL_RE.test(String(city.name)))
            st_clean_names.set(k, String(city.name));
        }

        let rem_count = Object.keys(data).length;
        shard_entry_counts[fn] = rem_count;
        stats.total_settlements_after += rem_count;
        let reg_key = fn.replace(/_\d+\.json$|\.json$/, "");
        region_counts[reg_key] = (region_counts[reg_key] || 0) + rem_count;

        if (dirty) {
          stats.shard_files_modified++;
          if (apply_mode) {
            let serialised = JSON.stringify(data);
            this.atomicWriteSync(path.join(VISU_DIR, fn), serialised);
            this.atomicWriteSync(path.join(TRANS_DIR, fn), serialised);
            this.atomicWriteSync(path.join(DV_DIR, fn), serialised);
          }
        }
      }

      //Update stadester_manifest.json across all 3 mirrors
      if (apply_mode && stats.shard_files_modified > 0) {
        let man_p = path.join(VISU_DIR, "stadester_manifest.json");
        let man = JSON.parse(fs.readFileSync(man_p, "utf8"));
        let now_iso = new Date().toISOString();
        man.total_cities = stats.total_settlements_after;
        man.total_entries = stats.total_settlements_after;
        man.total_settlements = stats.total_settlements_after;
        if (man.regions && typeof man.regions === "object") {
          for (let rk of Object.keys(man.regions)) {
            if (region_counts[rk] !== undefined) {
              if (typeof man.regions[rk] === "number") man.regions[rk] = region_counts[rk];
              else if (man.regions[rk] && typeof man.regions[rk] === "object") {
                if (man.regions[rk].count !== undefined) man.regions[rk].count = region_counts[rk];
                if (man.regions[rk].entries !== undefined) man.regions[rk].entries = region_counts[rk];
                if (man.regions[rk].cities !== undefined) man.regions[rk].cities = region_counts[rk];
              }
            }
          }
        }
        if (Array.isArray(man.shards)) {
          for (let s_i = 0; s_i < man.shards.length; s_i++) {
            let sh = man.shards[s_i];
            if (sh && sh.file && shard_entry_counts[sh.file] !== undefined) {
              if (sh.count !== undefined) sh.count = shard_entry_counts[sh.file];
              if (sh.entries !== undefined) sh.entries = shard_entry_counts[sh.file];
              if (sh.cities !== undefined) sh.cities = shard_entry_counts[sh.file];
            }
          }
        }
        man.toponymy_structural_repair = {
          applied_at_gmt0: now_iso,
          shard_deleted: stats.shard_deleted_entries,
          shard_renamed: stats.shard_names_repaired
        };
        let man_str = JSON.stringify(man, null, 2);
        this.atomicWriteSync(path.join(VISU_DIR, "stadester_manifest.json"), man_str);
        this.atomicWriteSync(path.join(TRANS_DIR, "stadester_manifest.json"), man_str);
        this.atomicWriteSync(path.join(DV_DIR, "stadester_manifest.json"), man_str);
      }

      //Helper to repair a single city_metadata record in place
      let repairMetaRecord = (arg0_rec, arg1_file_name) => {
        let rec = arg0_rec;
        let fn = arg1_file_name;
        let changed = false;
        let k = String(rec.key || "");
        let cur_name = String(rec.name || "").trim();

        //1. Resolve canonical name (explicit / Macedonian / Kanji-from-Stadestér / string cleaning / parenthetical strip)
        let target = this.resolveTargetName(k, cur_name, st_clean_names);
        let next_name = cur_name;
        let extra_aliases = [];
        let preserve_old = false;

        if (target) {
          next_name = target.name;
          extra_aliases = target.extra_aliases || [];
          preserve_old = target.preserve_old_alias;
        } else {
          next_name = this.cleanStringValue(cur_name, true);
        }

        if (fn === "02_polaris.json" && /\([^)]*\)/.test(next_name)) {
          next_name = this.stripArchaeologicalParenthetical(next_name);
          stats.cm_paren_stripped++;
        }

        if (next_name && next_name !== cur_name) {
          changes_log.cm_renamed.push({ after: next_name, before: cur_name, file: fn, key: k });
          if (!Array.isArray(rec.other_names)) rec.other_names = [];
          if (preserve_old && cur_name && !rec.other_names.includes(cur_name))
            rec.other_names.push(cur_name);
          for (let e_i = 0; e_i < extra_aliases.length; e_i++) {
            if (extra_aliases[e_i] && !rec.other_names.includes(extra_aliases[e_i]))
              rec.other_names.push(extra_aliases[e_i]);
          }
          rec.name = next_name;
          stats.cm_names_repaired++;
          changed = true;
        } else if (extra_aliases.length > 0) {
          if (!Array.isArray(rec.other_names)) rec.other_names = [];
          for (let e_i = 0; e_i < extra_aliases.length; e_i++) {
            if (extra_aliases[e_i] && !rec.other_names.includes(extra_aliases[e_i])) {
              rec.other_names.push(extra_aliases[e_i]);
              changed = true;
            }
          }
        }

        //Ensure 00_capitals Macedonian capitals get clean historical_names if empty
        if (fn === "00_capitals.json" && target && (!Array.isArray(rec.historical_names) || rec.historical_names.length === 0)) {
          if (k === "Охрид-North Macedonia") {
            rec.historical_names = [{ date: "-300.1.1", name: "Lychnidos" }, { date: "879.1.1", name: "Ohrid" }];
            changed = true;
          } else if (k === "Прилеп-North Macedonia") {
            rec.historical_names = [{ date: "1014.1.1", name: "Prilep" }];
            changed = true;
          } else if (k === "Крушево-North Macedonia") {
            rec.historical_names = [{ date: "1467.1.1", name: "Kruševo" }];
            changed = true;
          }
        }

        //2. Repair historical_names (non-Latin, mojibake, HTML entities, parentheticals, bad dates 0.1.1 -> 1.1.1, sort)
        if (Array.isArray(rec.historical_names) && rec.historical_names.length > 0) {
          let new_hn = [];
          let seen_date_name = new Set();
          for (let h_i = 0; h_i < rec.historical_names.length; h_i++) {
            let h = rec.historical_names[h_i];
            if (!h || typeof h !== "object") continue;
            let h_date = String(h.date || "").trim();
            let h_name = String(h.name || "").trim();
            let orig_h_date = h_date;
            let orig_h_name = h_name;

            //Fix year 0.x.y -> 1.x.y (no year 0 in BCE/CE historical calendar)
            if (/^0\.(\d+)\.(\d+)$/.test(h_date)) {
              h_date = h_date.replace(/^0\./, "1.");
              stats.cm_bad_dates_fixed++;
              changed = true;
            }

            //Repair historical name
            if (target && (orig_h_name === cur_name || NON_LATIN_CANONICAL_RE.test(orig_h_name) || Object.prototype.hasOwnProperty.call(EXACT_ALIAS_REPAIRS, orig_h_name))) {
              h_name = target.name;
            } else if (Object.prototype.hasOwnProperty.call(MACEDONIAN_CYRILLIC_MAP, h_name)) {
              h_name = MACEDONIAN_CYRILLIC_MAP[h_name];
            } else {
              h_name = this.cleanStringValue(h_name, true);
              if (NON_LATIN_CANONICAL_RE.test(h_name) && rec.name && !NON_LATIN_CANONICAL_RE.test(rec.name))
                h_name = rec.name;
            }

            if (fn === "02_polaris.json" && /\([^)]*\)/.test(h_name)) {
              h_name = this.stripArchaeologicalParenthetical(h_name);
              stats.cm_paren_stripped++;
            }

            if (h_name !== orig_h_name) {
              stats.cm_hist_repaired++;
              changed = true;
            }

            let sig = `${h_date}|${h_name.toLowerCase()}`;
            if (h_date && h_name && !seen_date_name.has(sig)) {
              seen_date_name.add(sig);
              new_hn.push({ date: h_date, name: h_name });
            } else {
              changed = true;
            }
          }

          //Ensure chronological sort order
          let sorted_hn = new_hn.slice().sort(function (arg0_a, arg1_b) {
            let pa = String(arg0_a.date).split(".").map(Number);
            let pb = String(arg1_b.date).split(".").map(Number);
            let ya = (pa[0] || 0) + ((pa[1] || 1) - 1)/12 + ((pa[2] || 1) - 1)/365;
            let yb = (pb[0] || 0) + ((pb[1] || 1) - 1)/12 + ((pb[2] || 1) - 1)/365;
            return ya - yb;
          });
          if (JSON.stringify(sorted_hn) !== JSON.stringify(rec.historical_names)) {
            rec.historical_names = sorted_hn;
            changed = true;
          }
        }

        //3. Clean & deduplicate other_names (HTML entities, semicolons, quotes, mojibake, foreign script in Latin-only countries, case-insensitive duplicates)
        if (Array.isArray(rec.other_names) && rec.other_names.length > 0) {
          let canonical_ci = new Set();
          if (rec.name) canonical_ci.add(String(rec.name).trim().toLowerCase());
          if (Array.isArray(rec.historical_names)) {
            for (let h_i = 0; h_i < rec.historical_names.length; h_i++) {
              let hn_s = String(rec.historical_names[h_i] && rec.historical_names[h_i].name || "").trim();
              if (hn_s) canonical_ci.add(hn_s.toLowerCase());
            }
          }

          let cleaned_other = [];
          let seen_ci = new Set(canonical_ci);
          let orig_len = rec.other_names.length;
          for (let o_i = 0; o_i < rec.other_names.length; o_i++) {
            let pieces = this.cleanOtherNameEntry(rec.other_names[o_i], rec.country, rec.coords, profiles);
            for (let p_i = 0; p_i < pieces.length; p_i++) {
              let pc = pieces[p_i];
              let low = pc.toLowerCase();
              if (seen_ci.has(low)) {
                stats.cm_dup_other_removed++;
                continue;
              }
              seen_ci.add(low);
              cleaned_other.push(pc);
            }
          }

          if (JSON.stringify(cleaned_other) !== JSON.stringify(rec.other_names)) {
            rec.other_names = cleaned_other;
            if (cleaned_other.length !== orig_len || true) stats.cm_other_cleaned++;
            changed = true;
          }
        }

        return changed;
      };

      //Pass 2: Repair partitioned city_metadata/*.json & refresh manifest
      let cm_files = fs.readdirSync(META_DIR).filter(function (arg0_f) {
        return /^\d+_.*\.json$/.test(arg0_f);
      }).sort();
      let cm_counts = new Map();
      let cm_hashes = new Map();

      for (let i = 0; i < cm_files.length; i++) {
        let fn = cm_files[i];
        let mp = path.join(META_DIR, fn);
        let raw_str = fs.readFileSync(mp, "utf8");
        let arr = JSON.parse(raw_str);
        if (!Array.isArray(arr)) continue;

        let out_arr = [];
        let file_dirty = false;

        for (let x = 0; x < arr.length; x++) {
          let rec = arr[x];
          if (!rec || typeof rec !== "object") continue;
          let k = String(rec.key || "");

          if (SHARD_AND_META_DELETE_KEYS.has(k) || META_ONLY_ORPHAN_DELETE_KEYS.has(k)) {
            changes_log.cm_deleted.push({ file: fn, key: k, name: rec.name });
            stats.cm_deleted_entries++;
            file_dirty = true;
            continue;
          }

          if (repairMetaRecord(rec, fn)) file_dirty = true;
          out_arr.push(rec);
        }

        let final_str = raw_str;
        if (file_dirty) {
          stats.cm_files_modified++;
          if (apply_mode) {
            final_str = JSON.stringify(out_arr, null, 2);
            this.atomicWriteSync(mp, final_str);
          }
        }
        cm_counts.set(fn, out_arr.length);
        cm_hashes.set(fn, crypto.createHash("sha256").update(final_str).digest("hex"));
      }

      if (apply_mode && stats.cm_files_modified > 0) {
        let man_path = path.join(META_DIR, "city_metadata_manifest.json");
        let man = JSON.parse(fs.readFileSync(man_path, "utf8"));
        let sum_all = 0;
        if (Array.isArray(man.shards)) {
          for (let i = 0; i < man.shards.length; i++) {
            let s = man.shards[i];
            if (cm_counts.has(s.file)) {
              s.count = cm_counts.get(s.file);
              s.sha256 = cm_hashes.get(s.file);
            }
            sum_all += Number(s.count || 0);
          }
        }
        let now_iso = new Date().toISOString();
        man.generated_at_gmt0 = now_iso;
        man.updated_at_gmt0 = now_iso;
        man.total_entries = sum_all;
        man.total_records = sum_all;
        this.atomicWriteSync(man_path, JSON.stringify(man, null, 2));
      }

      //Pass 3: Repair legacy monolithic city_metadata.json
      if (fs.existsSync(META_MONO)) {
        let mono_arr = JSON.parse(fs.readFileSync(META_MONO, "utf8"));
        if (Array.isArray(mono_arr)) {
          let mono_out = [];
          let mono_dirty = false;
          for (let i = 0; i < mono_arr.length; i++) {
            let rec = mono_arr[i];
            if (!rec || typeof rec !== "object") continue;
            let k = String(rec.key || "");
            if (SHARD_AND_META_DELETE_KEYS.has(k) || META_ONLY_ORPHAN_DELETE_KEYS.has(k)) {
              stats.mono_deleted_entries++;
              mono_dirty = true;
              continue;
            }
            if (repairMetaRecord(rec, "city_metadata.json")) {
              stats.mono_repaired_entries++;
              mono_dirty = true;
            }
            mono_out.push(rec);
          }
          if (apply_mode && mono_dirty) {
            this.atomicWriteSync(META_MONO, JSON.stringify(mono_out, null, 2));
          }
        }
      }

      fs.mkdirSync(REPORT_DIR, { recursive: true });
      let report_obj = {
        changes: changes_log,
        generated_at_gmt0: new Date().toISOString(),
        stats: stats
      };
      this.atomicWriteSync(
        path.join(REPORT_DIR, apply_mode ? "repair_commit_report.json" : "repair_dry_run_report.json"),
        JSON.stringify(report_obj, null, 2)
      );

      console.log("[StadesterToponymyRepair] Complete:", JSON.stringify(stats, null, 2));

      //Return statement
      return report_obj;
    }
  };

  if (require.main === module) {
    let apply_flag = process.argv.includes("--apply");
    stadester_toponymy_repair.run({ apply: apply_flag });
  }

  module.exports = { stadester_toponymy_repair: stadester_toponymy_repair };
}
