//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));
let ip = require(path.join(__dirname, "indus", "indus_pool.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

//Initialise functions
{
  /**
   * Emits medieval subadministrative divisions across 1000-1700 AD (plus Sri Lanka 1000-1796).
   * @alias indus_historical_layers.addMedievalLayers
   *
   * @param {Function} arg0_add_fn
   * @param {Object} arg1_idx
   * @param {Object} arg2_pool
   * @param {Object} arg3_meta
   * @param {Object|null} [arg4_domain_clip=null]
   * @param {Object|null} [arg5_chola_clip=null]
   */
  let addMedievalLayers = async function (
    arg0_add_fn,
    arg1_idx,
    arg2_pool,
    arg3_meta,
    arg4_domain_clip,
    arg5_chola_clip
  ) {
    //Convert from parameters
    let add_fn = arg0_add_fn;
    let chola_clip = arg5_chola_clip || null;
    let domain_clip = arg4_domain_clip || null;
    let idx = arg1_idx;
    let meta = arg3_meta;
    let pool = arg2_pool;

    //Declare local instance variables
    let hist_endo = meta.historical_subadmin_endonyms;
    let src_tbl = meta.sources;
    let med_src = `${src_tbl.schwartzberg_medieval}; ${src_tbl.habib_sultanate}`;
    let sl_src = src_tbl.sl_hgis;
    let tbls = ip.getIndusTables();

    // 1. Early Medieval (1000-1244 AD)
    let early_specs = [
      {
        state_id: 2370, uid_prefix: "ghaznavid", adm_level: 1,
        start_ymd: [998, 1, 1], end_ymd: [1186, 1, 1], ref_ymd: [1020, 7, 1], source: med_src,
        zones: [
          ["Peshawar (Ghaznavid)", ["Peshawar", "Mardan", "Nowshera", "Charsadda", "Swabi", "Kohat", "Bannu", "Dera Ismail Khan", "Hazara", "Abbottabad", "Mansehra"]],
          ["Lahore (Ghaznavid)", ["Lahore", "Kasur", "Sheikhpura", "Amritsar", "Gurdaspur", "Sialkot", "Gujranwala", "Gujrat", "Jhelum", "Rawalpindi", "Attock", "Sargodha", "Faisalabad", "Jhang"]],
          ["Multan (Ghaznavid)", ["Multan", "Khanewal", "Bahawalpur", "Bahawalnagar", "Muzaffargarh", "Dera Ghazi Khan", "Sahiwal", "Okara", "Pakpattan"]]
        ]
      },
      {
        state_id: 1951, uid_prefix: "pratihara", adm_level: 1,
        start_ymd: [850, 1, 1], end_ymd: [1018, 1, 1], ref_ymd: [1000, 7, 1], source: med_src,
        zones: [
          ["Kanyakubja (Kanauj-Doab)", ["Kannauj", "Farrukhabad", "Kanpur Nagar", "Kanpur Dehat", "Etawah", "Auraiya", "Mainpuri", "Agra", "Aligarh", "Mathura", "Allahabad", "Fatehpur", "Lucknow", "Unnao", "Faizabad", "Varanasi", "Jaunpur", "Gorakhpur"]],
          ["Gopadri (Gwalior-Bundelkhand)", ["Gwalior", "Morena", "Bhind", "Datia", "Shivpuri", "Jhansi", "Jalaun", "Hamirpur", "Banda", "Chhatarpur", "Tikamgarh", "Rewa", "Satna"]],
          ["Avanti (Malwa)", ["Ujjain", "Indore", "Dewas", "Dhar", "Ratlam", "Mandsaur", "Vidisha", "Bhopal", "Raisen", "Sehore", "Kota", "Jhalawar"]]
        ]
      },
      {
        state_id: 1926, uid_prefix: "pala", adm_level: 1,
        start_ymd: [800, 1, 1], end_ymd: [1161, 1, 1], ref_ymd: [1000, 7, 1], source: med_src,
        zones: [
          ["Gauda-Varendra", ["Malda", "Dinajpur", "Dakshin Dinajpur", "Uttar Dinajpur", "Rajshahi", "Bogra", "Rangpur", "Pabna", "Murshidabad", "Birbhum"]],
          ["Magadha (Bihar)", ["Patna", "Nalanda", "Gaya", "Nawada", "Aurangabad", "Bhojpur", "Bhagalpur", "Munger", "Muzaffarpur", "Darbhanga", "Purnia"]],
          ["Vanga-Rarh", ["Dhaka", "Mymensingh", "Comilla", "Faridpur", "Barisal", "Jessore", "Nadia", "Burdwan", "Hooghly", "Bankura", "Midnapore"]]
        ]
      },
      {
        state_id: 2367, uid_prefix: "wchalukya", adm_level: 1,
        start_ymd: [973, 1, 1], end_ymd: [1189, 1, 1], ref_ymd: [1000, 7, 1], source: med_src,
        zones: [
          ["Kalyani (Bidar-Gulbarga)", ["Bidar", "Gulbarga", "Osmanabad", "Latur", "Nanded", "Parbhani", "Aurangabad", "Beed", "Solapur"]],
          ["Belgaum-Dharwar (Belvola)", ["Belgaum", "Dharwad", "Gadag", "Haveri", "Bijapur", "Bagalkot", "Kolhapur", "Sangli", "Satara"]],
          ["Raichur Doab", ["Raichur", "Koppal", "Bellary", "Kurnool", "Mahbubnagar"]],
          ["Nolambavadi", ["Chitradurga", "Davanagere", "Tumkur", "Anantapur", "Shimoga"]]
        ]
      },
      {
        state_id: 2275, uid_prefix: "paramara", adm_level: 1,
        start_ymd: [972, 1, 1], end_ymd: [1305, 1, 1], ref_ymd: [1050, 7, 1], source: med_src,
        zones: [
          ["Dhara-Mandu (Paramara)", ["Dhar", "Indore", "West Nimar", "Barwani", "Jhabua", "Dewas"]],
          ["Ujjain-Malwa (Paramara)", ["Ujjain", "Ratlam", "Mandsaur", "Neemuch", "Shajapur", "Rajgarh"]],
          ["Bhilsa-Raisen (Paramara)", ["Vidisha", "Raisen", "Bhopal", "Sehore", "Hoshangabad", "Sagar"]]
        ]
      },
      {
        state_id: 2392, uid_prefix: "kalachuri", adm_level: 1,
        start_ymd: [875, 1, 1], end_ymd: [1212, 1, 1], ref_ymd: [1050, 7, 1], source: med_src,
        zones: [
          ["Tripuri (Jabalpur)", ["Jabalpur", "Katni", "Mandla", "Dindori", "Seoni", "Narsimhapur", "Damoh"]],
          ["Dahal-Baghelkhand", ["Rewa", "Satna", "Sidhi", "Shahdol", "Umaria", "Panna"]],
          ["Ratnapura (Dakshin Kosala)", ["Bilaspur", "Korba", "Raipur", "Durg", "Janjgir-Champa", "Raigarh"]]
        ]
      },
      {
        state_id: 1919, uid_prefix: "echalukya", adm_level: 1,
        start_ymd: [624, 1, 1], end_ymd: [1189, 1, 1], ref_ymd: [1050, 7, 1], source: med_src,
        zones: [
          ["Vengi (Eastern Chalukya)", ["West Godavari", "Krishna", "Khammam"]],
          ["Rajahmundry (Eastern Chalukya)", ["East Godavari", "Visakhapatnam", "Vizianagaram"]],
          ["Guntur-Nellore (Eastern Chalukya)", ["Guntur", "Prakasam", "Nellore"]]
        ]
      },
      {
        state_id: 2269, uid_prefix: "chaulukya", adm_level: 1,
        start_ymd: [940, 1, 1], end_ymd: [1244, 1, 1], ref_ymd: [1100, 7, 1], source: med_src,
        zones: [
          ["Anahilapataka (Patan)", ["Patan", "Banas Kantha", "Mahesana", "Sabar Kantha", "Kachchh"]],
          ["Ahmadabad-Kheda (Chaulukya)", ["Ahmadabad", "Gandhinagar", "Kheda", "Anand", "Surendranagar"]],
          ["Saurashtra (Chaulukya)", ["Junagadh", "Porbandar", "Amreli", "Bhavnagar", "Rajkot", "Jamnagar"]],
          ["Lata (Bharuch-Surat)", ["Vadodara", "Panch Mahals", "Bharuch", "Surat", "Navsari"]]
        ]
      },
      {
        state_id: 2948, uid_prefix: "sena", adm_level: 1,
        start_ymd: [1097, 1, 1], end_ymd: [1230, 1, 1], ref_ymd: [1180, 7, 1], source: med_src,
        zones: [
          ["Gauda (Lakhnauti Sena)", ["Malda", "Dinajpur", "Rajshahi", "Bogra", "Murshidabad", "Birbhum"]],
          ["Vanga (Vikrampur)", ["Dhaka", "Faridpur", "Barisal", "Comilla", "Noakhali", "Mymensingh"]],
          ["Rarh (Nabadwip)", ["Nadia", "Burdwan", "Hooghly", "Howrah", "Bankura", "Midnapore", "Jessore", "Khulna"]]
        ]
      },
      {
        state_id: 2193, uid_prefix: "kamarupa_early", adm_level: 1,
        start_ymd: [900, 1, 1], end_ymd: [1100, 1, 1], ref_ymd: [1000, 7, 1], source: med_src,
        zones: [
          ["Pragjyotishpura (Kamrup)", ["Kamrup", "Barpeta", "Nalbari", "Goalpara", "Dhubri", "Kokrajhar"]],
          ["Sonitpur-Darrang", ["Darrang", "Sonitpur", "Nagaon", "Morigaon"]],
          ["Sadiya-Upper Assam", ["Jorhat", "Sibsagar", "Dibrugarh", "Tinsukia", "Lakhimpur"]]
        ]
      },
      {
        state_id: 1681, uid_prefix: "kamarupa_late", adm_level: 1,
        start_ymd: [1100, 1, 1], end_ymd: [1250, 1, 1], ref_ymd: [1150, 7, 1], source: med_src,
        zones: [
          ["Pragjyotishpura (Kamrup)", ["Kamrup", "Barpeta", "Nalbari", "Goalpara", "Dhubri", "Kokrajhar"]],
          ["Sonitpur-Darrang", ["Darrang", "Sonitpur", "Nagaon", "Morigaon"]],
          ["Sadiya-Upper Assam", ["Jorhat", "Sibsagar", "Dibrugarh", "Tinsukia", "Lakhimpur"]]
        ]
      },
      {
        state_id: 2667, uid_prefix: "gahadavala", adm_level: 1,
        start_ymd: [1090, 1, 1], end_ymd: [1194, 1, 1], ref_ymd: [1140, 7, 1], source: med_src,
        zones: [
          ["Kashi (Gahadavala)", ["Varanasi", "Jaunpur", "Ghazipur", "Azamgarh", "Mirzapur", "Allahabad"]],
          ["Kanyakubja (Gahadavala)", ["Kannauj", "Farrukhabad", "Kanpur Nagar", "Kanpur Dehat", "Etawah", "Unnao"]],
          ["Ayodhya (Gahadavala)", ["Faizabad", "Lucknow", "Bara Banki", "Sultanpur", "Gonda", "Bahraich", "Gorakhpur"]]
        ]
      }
    ];

    for (let i = 0; i < early_specs.length; i++) {
      let sp = early_specs[i];
      let ex_g = (sp.uid_prefix === "wchalukya" || sp.uid_prefix === "echalukya") ? chola_clip : null;
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, sp, domain_clip, ex_g);
    }

    // 2. 1164-1434 Regional Kingdoms & Ghurid Empire
    let mid_specs = [
      {
        state_id: 2938, uid_prefix: "ghurid", adm_level: 1,
        start_ymd: [1192, 1, 1], end_ymd: [1206, 6, 1], ref_ymd: [1200, 7, 1], source: med_src,
        zones: [
          ["Lahore", ["Lahore", "Kasur", "Amritsar", "Sialkot", "Gujranwala", "Gujrat", "Rawalpindi", "Jhelum", "Faisalabad"]],
          ["Multan", ["Multan", "Bahawalpur", "Muzaffargarh", "Dera Ghazi Khan", "Sahiwal", "Jhang"]],
          ["Siwistan and Bhakkar", ["Sukkur", "Shikarpur", "Larkana", "Dadu", "Hyderabad", "Thatta", "Karachi"]],
          ["Delhi (Dar-ul-Mulk)", ["Delhi", "Gurgaon", "Rohtak", "Hisar", "Karnal", "Ambala", "Patiala", "Meerut", "Aligarh", "Agra"]],
          ["Badaun and Sambhal", ["Budaun", "Bareilly", "Moradabad", "Rampur", "Bijnor", "Shahjahanpur"]],
          ["Kara and Manikpur", ["Allahabad", "Kanpur Nagar", "Fatehpur", "Lucknow", "Faizabad", "Varanasi", "Jaunpur"]],
          ["Bihar", ["Patna", "Gaya", "Bhagalpur", "Munger", "Muzaffarpur", "Darbhanga", "Saran", "Shahabad"]],
          ["Lakhnauti (Gaur)", ["Malda", "Dinajpur", "Rajshahi", "Bogra", "Murshidabad", "Birbhum", "Burdwan"]]
        ]
      },
      {
        state_id: 2533, uid_prefix: "seuna", adm_level: 1,
        start_ymd: [1187, 1, 1], end_ymd: [1317, 1, 1], ref_ymd: [1250, 7, 1], source: med_src,
        zones: [
          ["Devagiri (Seuna)", ["Aurangabad", "Jalna", "Beed", "Ahmadnagar", "Nashik", "Parbhani", "Osmanabad", "Bidar"]],
          ["Desh (Poona-Satara)", ["Pune", "Satara", "Sangli", "Solapur", "Kolhapur", "Belgaum", "Bijapur"]],
          ["Khandesh (Seuna)", ["Jalgaon", "Dhule", "Nandurbar", "Burhanpur", "West Nimar"]],
          ["Vidarbha (Berar)", ["Buldana", "Akola", "Amravati", "Washim", "Yavatmal", "Nagpur", "Wardha"]]
        ]
      },
      {
        state_id: 3098, uid_prefix: "hoysala", adm_level: 1,
        start_ymd: [1190, 1, 1], end_ymd: [1343, 1, 1], ref_ymd: [1250, 7, 1], source: med_src,
        zones: [
          ["Dwarasamudra (Hassan)", ["Hassan", "Chikmagalur", "Kodagu", "Dakshina Kannada", "Udupi"]],
          ["Talkad (Mysore)", ["Mysore", "Mandya", "Chamarajanagar", "Salem", "Dharmapuri"]],
          ["Gangavadi (Bangalore-Kolar)", ["Bangalore", "Bangalore Rural", "Kolar", "Tumkur", "Chitradurga", "Shimoga"]]
        ]
      },
      {
        state_id: 3004, uid_prefix: "kakatiya", adm_level: 1,
        start_ymd: [1164, 1, 1], end_ymd: [1323, 1, 1], ref_ymd: [1300, 7, 1], source: med_src,
        zones: [
          ["Warangal (Orugallu)", ["Warangal", "Karimnagar", "Adilabad", "Nizamabad", "Medak", "Hyderabad", "Rangareddi"]],
          ["Sabbinadu (Khammam-Nalgonda)", ["Khammam", "Nalgonda", "Mahbubnagar"]],
          ["Velanadu (Coastal Andhra)", ["Guntur", "Krishna", "Prakasam", "Nellore", "East Godavari", "West Godavari"]]
        ]
      },
      {
        state_id: 1417, uid_prefix: "pandya", adm_level: 1,
        start_ymd: [1216, 1, 1], end_ymd: [1330, 1, 1], ref_ymd: [1300, 7, 1], source: med_src,
        zones: [
          ["Madurai (Pandya Core)", ["Madurai", "Theni", "Dindigul", "Sivaganga", "Ramanathapuram", "Virudhunagar"]],
          ["Tirunelveli (Ten-Pandi)", ["Tirunelveli", "Thoothukkudi", "Kanniyakumari", "Thiruvananthapuram", "Kollam"]],
          ["Chola-Kaveri (Pandya)", ["Tiruchirappalli", "Thanjavur", "Pudukkottai", "Cuddalore", "Villupuram", "Nagapattinam", "Kancheepuram", "Vellore"]]
        ]
      },
      {
        state_id: 1900, uid_prefix: "eganga", adm_level: 1,
        start_ymd: [1078, 1, 1], end_ymd: [1434, 1, 1], ref_ymd: [1300, 7, 1], source: med_src,
        zones: [
          ["Utkala (Cuttack-Puri)", ["Cuttack", "Puri", "Khordha", "Balasore", "Bhadrak", "Jajapur", "Kendrapara", "Mayurbhanj", "Midnapore"]],
          ["Kalinga (Ganjam)", ["Ganjam", "Gajapati", "Srikakulam", "Vizianagaram", "Visakhapatnam", "Koraput"]],
          ["Dakshina Kosala (Sambalpur)", ["Sambalpur", "Bargarh", "Bolangir", "Kalahandi", "Sundargarh", "Anugul", "Dhenkanal"]]
        ]
      }
    ];

    for (let i = 0; i < mid_specs.length; i++) {
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, mid_specs[i]);
    }

    // 3. Delhi Sultanate Iqtas / Wilayats across 1206-1526
    let delhi_north_iqtas = tbls.DELHI_NORTH_IQTAS;
    let delhi_deccan_iqtas = [
      ["Deogir (Daulatabad)", ["Aurangabad", "Jalna", "Bid", "Ahmadnagar", "Pune", "Nashik", "Jalgaon", "Dhule", "Nandurbar", "Parbhani", "Hingoli", "Nanded", "Osmanabad", "Latur", "Buldana", "Akola", "Amravati", "Washim"]],
      ["Telingana (Warangal)", ["Warangal", "Karimnagar", "Nizamabad", "Adilabad", "Khammam", "Nalgonda", "Hyderabad", "Rangareddi", "Medak", "Mahbubnagar"]],
      ["Ma'bar (Madurai)", ["Madurai", "Theni", "Dindigul", "Sivaganga", "Ramanathapuram", "Virudhunagar", "Tirunelveli", "Thoothukkudi", "Tiruchirappalli", "Thanjavur", "Pudukkottai"]]
    ];
    let delhi_eras = [
      ["mamluk", 3127, [1206, 6, 1], [1291, 1, 1], [1250, 7, 1]],
      ["khilji", 3576, [1291, 1, 1], [1321, 1, 1], [1305, 7, 1]],
      ["tughlaq", 3127, [1321, 1, 1], [1398, 12, 1], [1340, 7, 1]],
      ["sayyid_lodi", 3127, [1398, 12, 1], [1526, 4, 21], [1475, 7, 1]]
    ];
    for (let i = 0; i < delhi_eras.length; i++) {
      let [tag, sid_d, y0, y1, yr_ref] = delhi_eras[i];
      let zones_d = delhi_north_iqtas.slice();
      if (tag === "khilji") zones_d = zones_d.concat(delhi_deccan_iqtas);
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, {
        adm_level: 1, end_ymd: y1, ref_ymd: yr_ref, source: med_src,
        start_ymd: y0, state_id: sid_d, uid_prefix: `delhi_${tag}`, zones: zones_d
      });
      if (tag === "tughlaq") {
        await ip.emitPolityZones(add_fn, idx, pool, hist_endo, {
          adm_level: 1, allow_single: true, end_ymd: [1347, 8, 3], ref_ymd: [1335, 7, 1],
          source: med_src, start_ymd: [1321, 1, 1], state_id: 3127,
          uid_prefix: "delhi_tughlaq_dec", zones: delhi_deccan_iqtas
        });
      }
    }

    // 4. Bahmani, Vijayanagara, Deccan/Bengal/Gujarat/Malwa/Ahom & Sri Lanka Kingdoms
    let late_med_specs = [
      {
        state_id: 3738, uid_prefix: "bahmani", adm_level: 1,
        start_ymd: [1348, 1, 1], end_ymd: [1527, 1, 1], ref_ymd: [1460, 7, 1], source: med_src,
        zones: [
          ["Gulbarga Taraf", ["Gulbarga", "Raichur", "Koppal", "Bijapur", "Bagalkot", "Belgaum", "Solapur", "Mahbubnagar"]],
          ["Daulatabad Taraf", ["Aurangabad", "Jalna", "Bid", "Ahmadnagar", "Pune", "Nashik", "Parbhani", "Osmanabad", "Latur", "Thane"]],
          ["Berar Taraf", ["Amravati", "Akola", "Buldana", "Washim", "Yavatmal", "Wardha", "Nagpur", "Adilabad"]],
          ["Bidar Taraf", ["Bidar", "Nanded", "Nizamabad", "Medak", "Hyderabad", "Rangareddi", "Karimnagar", "Warangal", "Nalgonda"]]
        ]
      },
      {
        state_id: 3700, uid_prefix: "vijay", adm_level: 1,
        start_ymd: [1336, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1450, 7, 1], source: med_src,
        zones: [
          ["Vijayanagara (Hampi) Rajya", ["Bellary", "Koppal", "Raichur", "Dharwad", "Gadag", "Haveri", "Chitradurga", "Davanagere", "Shimoga"]],
          ["Penukonda Rajya", ["Anantapur", "Kurnool", "Cuddapah", "Tumkur"]],
          ["Chandragiri Rajya", ["Chittoor", "Nellore", "Prakasam"]],
          ["Udayagiri-Kondavidu Rajya", ["Guntur", "Krishna", "West Godavari", "East Godavari"]],
          ["Mulbagal Rajya", ["Kolar", "Bangalore", "Bangalore Rural", "Mysore", "Mandya", "Chamarajanagar", "Hassan", "Chikmagalur"]],
          ["Tuluva (Barakur) Rajya", ["Dakshina Kannada", "Udupi", "Uttara Kannada", "Kodagu", "Kasaragod", "Kannur"]],
          ["Tondaimandalam (Vijayanagara)", ["Chennai", "Thiruvallur", "Kancheepuram", "Vellore", "Tiruvannamalai", "Viluppuram", "Cuddalore"]],
          ["Cholamandalam-Madurai (Vijayanagara)", ["Tiruchirappalli", "Thanjavur", "Nagapattinam", "Pudukkottai", "Salem", "Erode", "Coimbatore", "Madurai", "Dindigul", "Ramanathapuram", "Tirunelveli"]]
        ]
      },
      {
        state_id: 4567, uid_prefix: "mysore_early", adm_level: 1,
        start_ymd: [1566, 1, 1], end_ymd: [1686, 1, 1], ref_ymd: [1640, 7, 1], source: med_src,
        zones: [
          ["Seringapatam (Mysore)", ["Mandya", "Mysore", "Kodagu", "Hassan"]],
          ["Nanjangud-Chamarajanagar", ["Chamarajanagar", "Erode", "Nilgiris"]],
          ["Hassan-Chitaldrug (Mysore)", ["Tumkur", "Chitradurga", "Chikmagalur", "Shimoga", "Bangalore Rural"]]
        ]
      },
      {
        state_id: 3318, uid_prefix: "ahom", adm_level: 1,
        start_ymd: [1228, 1, 1], end_ymd: [1822, 1, 1], ref_ymd: [1700, 7, 1], source: med_src,
        zones: [
          ["Garhgaon (Upper Assam)", ["Sibsagar", "Jorhat", "Golaghat", "Dibrugarh", "Tinsukia"]],
          ["Kamrup (Guwahati)", ["Kamrup", "Barpeta", "Nalbari", "Goalpara", "Dhubri"]],
          ["Darrang-Nowgong", ["Darrang", "Sonitpur", "Nagaon", "Morigaon", "Karbi Anglong"]],
          ["Lakhimpur-Sadiya", ["Lakhimpur", "Dhemaji", "Lohit"]]
        ]
      },
      {
        state_id: 4112, uid_prefix: "bikaner_hist", adm_level: 1,
        start_ymd: [1550, 1, 1], end_ymd: [1818, 3, 9], ref_ymd: [1700, 7, 1], source: med_src,
        zones: [
          ["Bikaner (Rathore)", ["Bikaner"]],
          ["Churu-Sardargarh (Bikaner)", ["Churu", "Jhunjhunun"]],
          ["Hanumangarh-Bhatner (Bikaner)", ["Hanumangarh", "Ganganagar"]]
        ]
      },
      {
        state_id: 2970, uid_prefix: "jaisalmer_hist", adm_level: 1,
        start_ymd: [1550, 1, 1], end_ymd: [1818, 12, 12], ref_ymd: [1700, 7, 1], source: med_src,
        zones: [
          ["Jaisalmer (Bhati)", ["Jaisalmer"]],
          ["Pokaran-Phalodi (Jaisalmer)", ["Jodhpur", "Barmer"]]
        ]
      },
      {
        state_id: 2917, uid_prefix: "cutch_hist", adm_level: 1,
        start_ymd: [1550, 1, 1], end_ymd: [1819, 1, 1], ref_ymd: [1700, 7, 1], source: med_src,
        zones: [
          ["Anjar-Bhuj (Cutch)", ["Kachchh"]],
          ["Rapar-Vagad (Cutch)", ["Banas Kantha", "Patan", "Surendranagar"]]
        ]
      },
      {
        state_id: 3768, uid_prefix: "bengal_sult", adm_level: 1,
        start_ymd: [1353, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1450, 7, 1], source: med_src,
        zones: [
          ["Gaur (Lakhnauti)", ["Malda", "Murshidabad", "Birbhum", "Dinajpur", "Rajshahi", "Bogra", "Rangpur", "Pabna", "Purnia", "Katihar"]],
          ["Satgaon (Bengal Sultanate)", ["Hooghly", "Howrah", "Kolkata", "North 24 Parganas", "South 24 Parganas", "Nadia", "Burdwan", "Bankura", "Midnapore"]],
          ["Sonargaon (Bengal Sultanate)", ["Dhaka", "Mymensingh", "Tangail", "Faridpur", "Barisal", "Comilla", "Noakhali", "Jessore", "Khulna"]],
          ["Chittagong (Islamabad)", ["Chittagong", "Chittagong Hill Tracts", "Cox's Bazar"]],
          ["Sylhet (Srihatta)", ["Sylhet", "Habiganj", "Maulvibazar", "Sunamganj"]]
        ]
      },
      {
        state_id: 3891, uid_prefix: "jaunpur", adm_level: 1,
        start_ymd: [1395, 1, 1], end_ymd: [1421, 1, 1], ref_ymd: [1405, 7, 1], source: med_src,
        zones: [
          ["Jaunpur", ["Jaunpur", "Varanasi", "Ghazipur", "Azamgarh", "Mau", "Ballia", "Gorakhpur", "Basti", "Mirzapur", "Allahabad"]],
          ["Awadh", ["Lucknow", "Faizabad", "Sultanpur", "Gonda", "Bahraich", "Sitapur", "Hardoi", "Rae Bareli"]],
          ["Kara and Manikpur", ["Kanpur Nagar", "Fatehpur", "Banda", "Etawah", "Farrukhabad", "Mainpuri", "Bareilly", "Shahjahanpur"]],
          ["Tirhut (Mithila)", ["Patna", "Gaya", "Shahabad", "Saran", "Muzaffarpur", "Darbhanga", "Bhagalpur", "Munger"]]
        ]
      },
      {
        state_id: 3974, uid_prefix: "guj_sult", adm_level: 1,
        start_ymd: [1408, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1460, 7, 1], source: med_src,
        zones: [
          ["Patan (Nahrwala)", ["Patan", "Banas Kantha", "Mahesana", "Sabar Kantha"]],
          ["Ahmadabad", ["Ahmadabad", "Gandhinagar", "Kheda", "Anand", "Surendranagar"]],
          ["Champaner (Baroda)", ["Vadodara", "Panch Mahals", "Dohad", "Bharuch", "Narmada"]],
          ["Sorath (Junagadh)", ["Junagadh", "Porbandar", "Amreli", "Bhavnagar", "Rajkot", "Jamnagar"]],
          ["Surat", ["Surat", "Navsari", "Valsad", "The Dangs", "Thane"]]
        ]
      },
      {
        state_id: 3958, uid_prefix: "malwa_sult", adm_level: 1,
        start_ymd: [1402, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1460, 7, 1], source: med_src,
        zones: [
          ["Mandu and Dhar", ["Dhar", "Indore", "West Nimar", "Barwani", "Jhabua", "Dewas"]],
          ["Ujjain", ["Ujjain", "Ratlam", "Mandsaur", "Neemuch", "Shajapur", "Rajgarh"]],
          ["Chanderi", ["Guna", "Ashoknagar", "Shivpuri", "Lalitpur", "Tikamgarh", "Chhatarpur"]],
          ["Raisen and Bhilsa", ["Raisen", "Vidisha", "Bhopal", "Sehore", "Sagar", "Damoh", "Hoshangabad"]]
        ]
      },
      {
        state_id: 4031, uid_prefix: "gajapati", adm_level: 1,
        start_ymd: [1435, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1470, 7, 1], source: med_src,
        zones: [
          ["Utkala (Cuttack-Puri)", ["Cuttack", "Puri", "Khordha", "Baleshwar", "Bhadrak", "Mayurbhanj", "Midnapore"]],
          ["Kalinga (Ganjam)", ["Ganjam", "Gajapati", "Srikakulam", "Vizianagaram", "Visakhapatnam", "East Godavari", "Guntur"]],
          ["Dakshina Kosala (Sambalpur)", ["Sambalpur", "Bargarh", "Balangir", "Kalahandi", "Koraput", "Sundargarh"]]
        ]
      },
      {
        state_id: 4127, uid_prefix: "arghun", adm_level: 1,
        start_ymd: [1470, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1485, 7, 1], source: med_src,
        zones: [
          ["Bhakkar (Arghun)", ["Sukkur", "Ghotki", "Shikarpur", "Khairpur", "Jacobabad", "Multan", "Bahawalpur"]],
          ["Siwistan (Sehwan)", ["Larkana", "Dadu", "Jamshoro", "Nawabshah"]],
          ["Thatta (Arghun)", ["Thatta", "Karachi", "Hyderabad", "Badin", "Tharparkar", "Umerkot"]]
        ]
      },
      {
        state_id: 3917, uid_prefix: "gondwana", adm_level: 1,
        start_ymd: [1401, 1, 1], end_ymd: [1490, 1, 1], ref_ymd: [1460, 7, 1], source: med_src,
        zones: [
          ["Garha-Mandla", ["Jabalpur", "Mandla", "Dindori", "Seoni", "Narsimhapur", "Balaghat", "Shahdol"]],
          ["Chanda and Deogarh", ["Chandrapur", "Gadchiroli", "Chhindwara", "Betul", "Nagpur", "Bhandara"]]
        ]
      },
      {
        state_id: 4184, uid_prefix: "ahmadnagar", adm_level: 1,
        start_ymd: [1490, 5, 28], end_ymd: [1560, 1, 1], ref_ymd: [1530, 7, 1], source: med_src,
        zones: [
          ["Ahmadnagar (Nizam Shahi)", ["Ahmadnagar", "Pune", "Solapur", "Osmanabad", "Bid"]],
          ["Daulatabad (Nizam Shahi)", ["Aurangabad", "Jalna", "Nashik", "Parbhani", "Buldana"]],
          ["Konkan (Chaul)", ["Raigarh", "Thane", "Mumbai", "Mumbai (Suburban)"]]
        ]
      },
      {
        state_id: 2598, uid_prefix: "polonnaruwa", adm_level: 1, is_island: true,
        start_ymd: [1070, 1, 1], end_ymd: [1236, 1, 1], ref_ymd: [1150, 7, 1], source: sl_src,
        zones: [
          ["Rajarata (Polonnaruwa)", ["Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullaitivu", "Anuradhapura", "Polonnaruwa", "Trincomalee", "Puttalam"]],
          ["Maya (Polonnaruwa)", ["Kurunegala", "Matale", "Kandy", "Kegalle", "Gampaha", "Colombo", "Kalutara"]],
          ["Ruhuna (Polonnaruwa)", ["Batticaloa", "Ampara", "Badulla", "Monaragala", "Ratnapura", "Nuwara Eliya", "Galle", "Matara", "Hambantota"]]
        ]
      },
      {
        state_id: 3329, uid_prefix: "dambadeniya", adm_level: 1, is_island: true,
        start_ymd: [1232, 1, 1], end_ymd: [1341, 1, 1], ref_ymd: [1300, 7, 1], source: sl_src,
        zones: [
          ["Maya (Dambadeniya)", ["Kurunegala", "Puttalam", "Gampaha", "Colombo", "Kalutara", "Kegalle", "Kandy"]],
          ["Ruhuna (Dambadeniya)", ["Ratnapura", "Nuwara Eliya", "Badulla", "Monaragala", "Galle", "Matara", "Hambantota", "Ampara"]]
        ]
      },
      {
        state_id: 3727, uid_prefix: "gampola", adm_level: 1, is_island: true,
        start_ymd: [1341, 1, 1], end_ymd: [1415, 1, 1], ref_ymd: [1400, 7, 1], source: sl_src,
        zones: [
          ["Maya (Gampola)", ["Kandy", "Matale", "Kurunegala", "Kegalle", "Gampaha", "Colombo", "Kalutara"]],
          ["Ruhuna (Gampola)", ["Ratnapura", "Nuwara Eliya", "Badulla", "Monaragala", "Galle", "Matara", "Hambantota", "Batticaloa", "Ampara"]]
        ]
      },
      {
        state_id: 3256, uid_prefix: "jaffna_early", adm_level: 1, is_island: true,
        start_ymd: [1215, 1, 1], end_ymd: [1505, 1, 1], ref_ymd: [1400, 7, 1], source: sl_src,
        zones: [
          ["Jaffna (Yalppanam)", ["Jaffna", "Kilinochchi"]],
          ["Vanni (Kilinochchi-Mannar)", ["Mannar", "Vavuniya", "Mullaitivu", "Trincomalee", "Anuradhapura"]]
        ]
      },
      {
        state_id: 3977, uid_prefix: "kotte", adm_level: 1, is_island: true,
        start_ymd: [1412, 1, 1], end_ymd: [1597, 5, 27], ref_ymd: [1500, 7, 1], source: sl_src,
        zones: [
          ["Kotte (Western Lanka)", ["Colombo", "Gampaha", "Kalutara", "Puttalam", "Kurunegala"]],
          ["Sitawaka-Sabaragamuwa", ["Kegalle", "Ratnapura", "Kandy", "Matale", "Nuwara Eliya"]],
          ["Ruhuna (Kotte)", ["Galle", "Matara", "Hambantota", "Badulla", "Monaragala", "Ampara", "Batticaloa"]]
        ]
      },
      {
        state_id: 4355, uid_prefix: "port_ceylon", adm_level: 1, is_island: true,
        start_ymd: [1597, 5, 27], end_ymd: [1658, 6, 22], ref_ymd: [1600, 7, 1], source: sl_src,
        zones: [
          ["Colombo-Negombo (Portuguese Ceylon)", ["Colombo", "Gampaha", "Kalutara", "Puttalam"]],
          ["Galle-Matara (Portuguese Ceylon)", ["Galle", "Matara", "Hambantota", "Ratnapura"]]
        ]
      },
      {
        state_id: 4835, uid_prefix: "dutch_ceylon", adm_level: 1, is_island: true,
        start_ymd: [1640, 1, 1], end_ymd: [1796, 2, 14], ref_ymd: [1700, 7, 1], source: sl_src,
        zones: [
          ["Colombo-Galle (Dutch Ceylon)", ["Colombo", "Gampaha", "Kalutara", "Galle", "Matara", "Hambantota", "Puttalam"]],
          ["Jaffna-Trincomalee (Dutch Ceylon)", ["Jaffna", "Kilinochchi", "Mannar", "Mullaitivu", "Trincomalee", "Batticaloa", "Ampara"]]
        ]
      }
    ];

    for (let i = 0; i < late_med_specs.length; i++) {
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, late_med_specs[i], domain_clip);
    }
  };

  /**
   * Emits Maratha Prants (1738-1818), EIC Pre-1872 Collectorates (1765-1872), and 1800 Rajasthan/Punjab/Kashmir/Ceylon/Kalat divisions.
   * @alias indus_historical_layers.add1800Layers
   *
   * @param {Function} arg0_add_fn
   * @param {Object} arg1_idx
   * @param {Object} arg2_pool
   * @param {Object} arg3_p_mar
   * @param {Object} arg4_meta
   * @param {Object|null} arg5_brit_mask
   * @param {Object|null} [arg6_domain_clip=null]
   */
  let add1800Layers = async function (
    arg0_add_fn,
    arg1_idx,
    arg2_pool,
    arg3_p_mar,
    arg4_meta,
    arg5_brit_mask,
    arg6_domain_clip
  ) {
    //Convert from parameters
    let add_fn = arg0_add_fn;
    let brit_mask = arg5_brit_mask || null;
    let domain_clip = arg6_domain_clip || null;
    let idx = arg1_idx;
    let meta = arg4_meta;
    let p_mar = arg3_p_mar || {};
    let pool = arg2_pool;

    //Declare local instance variables
    let hist_endo = meta.historical_subadmin_endonyms;
    let src_tbl = meta.sources;
    let tbls = ip.getIndusTables();
    let ts_1780 = uf_time.dateToTs(1780, 7, 1);
    let ts_1800 = uf_time.dateToTs(1800, 7, 1);

    //Function body
    let pg_mar_1780 = await ip.polityGeomAt(idx, 5001, ts_1780);
    let pg_mar_1800 = await ip.polityGeomAt(idx, 5001, ts_1800);
    let maratha_prants = tbls.MARATHA_PRANTS;

    for (let i = 0; i < maratha_prants.length; i++) {
      let [house_nm, y0_m, y1_m, prants] = maratha_prants[i];
      let h_geom = p_mar[house_nm];
      if (!h_geom && house_nm === "Maratha Bundelkhand") {
        h_geom = p_mar["Maratha Bundelkhand (Peshwa East)"];
      }
      if (!h_geom) continue;
      let h_clip = pg_mar_1780 ? ((await lib.clipGeom(h_geom, pg_mar_1780)) || h_geom) : h_geom;
      for (let x = 0; x < prants.length; x++) {
        let [p_nm, dists] = prants[x];
        let rg = await ip.dissolve(pool, dists);
        if (!rg || !(await GeosFramework.intersects(rg, h_clip))) continue;
        let sg = await lib.clipGeom(rg, h_clip);
        if (!sg || (await GeosFramework.area(sg)) < 0.08) continue;
        sg = await ip.simplifyRepair(sg, 0.001);
        await add_fn(`INDUS::adm2::maratha_${ip.nk(p_nm)}`, 2, [{
          adm_level: 2,
          endonym: hist_endo[p_nm] || p_nm,
          geom: sg,
          name: p_nm,
          source: src_tbl.maratha_1760,
          state_id_override: 5001,
          t_end: uf_time.dateToTs(y1_m, 1, 1),
          t_start: uf_time.dateToTs(y0_m, 1, 1)
        }]);
      }
    }

    if (pg_mar_1800) {
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, {
        adm_level: 1, end_ymd: [1803, 12, 30], ref_ymd: [1800, 7, 1], source: src_tbl.maratha_1760,
        start_ymd: [1785, 1, 1], state_id: 5001, uid_prefix: "maratha_1800_nw",
        zones: [
          ["Jaipur-Shekhawati (Maratha)", ["Jaipur", "Dausa", "Sikar", "Jhunjhunun", "Sawai Madhopur", "Karauli", "Bharatpur", "Dhaulpur"]],
          ["Marwar-Jodhpur (Maratha)", ["Jodhpur", "Nagaur", "Pali", "Jalor", "Barmer", "Sirohi"]],
          ["Mewar-Udaipur (Maratha)", ["Udaipur", "Rajsamand", "Bhilwara", "Chittaurgarh", "Bundi", "Banswara", "Dungarpur"]],
          ["Sirhind-Patiala Frontier (Scindia)", ["Ludhiana", "Jalandhar", "Ferozepur", "Moga", "Sangrur", "Patiala", "Fatehgarh Sahib", "Ambala", "Chandigarh"]],
          ["Hisar-Karnal (Scindia)", ["Hisar", "Fatehabad", "Sirsa", "Bhiwani", "Jind", "Rohtak", "Sonipat", "Panipat", "Karnal", "Kaithal", "Kurukshetra", "Yamunanagar", "Rewari", "Mahendragarh"]]
        ]
      });
    }

    // 2. British East India Company Pre-1872 Collectorates / Zilas (1765..1872, 4717 -> 6477)
    let eic_collectorates = tbls.EIC_COLLECTORATES;
    let ts_1858 = uf_time.dateToTs(1858, 8, 2);
    let ts_1872 = uf_time.dateToTs(1872, 1, 1);
    let ts_1835 = uf_time.dateToTs(1835, 7, 1);
    let ts_1850 = uf_time.dateToTs(1850, 7, 1);
    let pg_eic_1800 = await ip.polityGeomAt(idx, 4717, ts_1800);
    let pg_eic_1835 = await ip.polityGeomAt(idx, 4717, ts_1835);
    let pg_eic_1850 = (await ip.polityGeomAt(idx, 4717, ts_1850)) || pg_eic_1835;
    let src_eic = `${src_tbl.british_india_hgis}; ${src_tbl.isded_british_india}`;

    for (let i = 0; i < eic_collectorates.length; i++) {
      let [c_nm, prov_nm, y0_c, dists] = eic_collectorates[i];
      let rg = await ip.dissolve(pool, dists);
      if (!rg) continue;
      let sg = null;
      if (y0_c <= 1800 && pg_eic_1800 && (await GeosFramework.intersects(rg, pg_eic_1800))) {
        let sg_try = await lib.clipGeom(rg, pg_eic_1800);
        if (sg_try && (await GeosFramework.area(sg_try)) >= 0.03) sg = sg_try;
      }
      if (!sg && pg_eic_1850 && (await GeosFramework.intersects(rg, pg_eic_1850))) {
        let sg_try = await lib.clipGeom(rg, pg_eic_1850);
        if (sg_try && (await GeosFramework.area(sg_try)) >= 0.03) sg = sg_try;
      }
      if (!sg) continue;
      if (brit_mask && y0_c > 1800) {
        let sg_b = await lib.clipGeom(sg, brit_mask);
        if (sg_b && (await GeosFramework.area(sg_b)) >= 0.04) sg = sg_b;
      }
      if ((await GeosFramework.area(sg)) < 0.03) continue;
      sg = await ip.simplifyRepair(sg, 0.001);

      let t0_c = uf_time.dateToTs(y0_c, 1, 1);
      let pg_t0 = await ip.polityGeomAt(idx, 4717, t0_c);
      if (!pg_t0 || (!(await GeosFramework.intersects(sg, pg_t0)) && (await GeosFramework.distance(sg, pg_t0)) > 1.2)) {
        if (pg_eic_1800 && (await GeosFramework.intersects(sg, pg_eic_1800))) {
          t0_c = ts_1800;
        } else if (pg_eic_1835 && (await GeosFramework.intersects(sg, pg_eic_1835))) {
          t0_c = ts_1835;
        } else {
          t0_c = uf_time.dateToTs(Math.max(y0_c, 1849), 1, 1);
        }
      }
      if (t0_c >= ts_1858) continue;
      let full_nm = `${c_nm} (${prov_nm})`;
      await add_fn(`INDUS::adm2::eic_${ip.nk(c_nm)}`, 2, [
        { adm_level: 2, endonym: full_nm, geom: sg, name: full_nm, source: src_eic, state_id_override: 4717, t_end: ts_1858, t_start: t0_c },
        { adm_level: 2, endonym: full_nm, geom: sg, name: full_nm, source: src_eic, state_id_override: 6477, t_end: ts_1872, t_start: ts_1858 }
      ]);
    }

    // 3. 1800 AD Oudh, Durrani, Kalat, Punjab, Rajasthan & Sri Lanka
    let specs_1800 = [
      {
        state_id: 5272, uid_prefix: "oudh_1800", adm_level: 1,
        start_ymd: [1765, 1, 1], end_ymd: [1816, 6, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Lucknow (Oudh)", ["Lucknow", "Unnao", "Rae Bareli", "Hardoi", "Sitapur", "Kheri"]],
          ["Faizabad (Oudh)", ["Faizabad", "Sultanpur", "Pratapgarh", "Bara Banki", "Gonda", "Bahraich"]],
          ["Rohilkhand (Oudh)", ["Bareilly", "Moradabad", "Rampur", "Budaun", "Bijnor", "Shahjahanpur", "Pilibhit"]],
          ["Allahabad (Oudh)", ["Allahabad", "Fatehpur", "Kanpur Nagar", "Kanpur Dehat", "Etawah"]],
          ["Gorakhpur (Oudh)", ["Gorakhpur", "Basti", "Deoria", "Azamgarh"]]
        ]
      },
      {
        state_id: 5325, uid_prefix: "durrani_1800", adm_level: 1,
        start_ymd: [1752, 1, 1], end_ymd: [1818, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Peshawar (Durrani)", ["Peshawar", "Mardan", "Charsadda", "Nowshera", "Swabi", "Kohat", "Bannu", "Khyber", "Kurram", "Swat", "Chitral"]],
          ["Kashmir (Durrani)", ["Anantnag", "Baramula", "Srinagar", "Pulwama", "Kupwara", "Badgam", "Azad Kashmir"]],
          ["Jammu (Durrani)", ["Jammu", "Kathua", "Udhampur", "Doda", "Punch", "Rajauri"]],
          ["Ladakh-Gilgit (Durrani)", ["Leh (Ladakh)", "Kargil", "Gilgit", "Skardu", "Diamer", "Ghizer", "Ghanche", "Astore", "Shigar", "Kharmang"]],
          ["Lahore (Durrani)", ["Lahore", "Kasur", "Sheikhpura", "Amritsar", "Gurdaspur", "Sialkot", "Gujranwala", "Gujrat", "Jhelum", "Rawalpindi", "Attock", "Sargodha", "Jalandhar", "Hoshiarpur", "Kangra"]],
          ["Multan (Durrani)", ["Multan", "Khanewal", "Muzaffargarh", "Bahawalpur", "Jhang", "Sahiwal", "Faisalabad"]],
          ["Thatta and Sindh (Durrani)", ["Thatta", "Karachi", "Hyderabad", "Badin", "Tharparkar", "Nawabshah", "Khairpur", "Sukkur", "Larkana", "Dadu"]],
          ["Derajat (Durrani)", ["Dera Ismail Khan", "Tank", "Dera Ghazi Khan", "Rajanpur", "Mianwali"]]
        ]
      },
      {
        state_id: 4980, uid_prefix: "kalat_1800", adm_level: 1,
        start_ymd: [1740, 1, 1], end_ymd: [1851, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Sarawan (Kalat)", ["Kalat", "Mastung", "Quetta", "Pishin", "Nushki", "Chagai"]],
          ["Jhalawan (Kalat)", ["Khuzdar", "Awaran", "Lasbela", "Kharan"]],
          ["Kachhi (Kalat)", ["Kachhi", "Jhal Magsi", "Nasirabad", "Jafarabad", "Sibi"]],
          ["Makran (Kalat)", ["Kech", "Panjgur", "Gwadar"]]
        ]
      },
      {
        state_id: 5173, uid_prefix: "patiala_1800", adm_level: 1,
        start_ymd: [1763, 1, 1], end_ymd: [1815, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Patiala (Phulkian)", ["Patiala", "Fatehgarh Sahib", "Sangrur"]],
          ["Bathinda-Barnala (Patiala)", ["Bathinda", "Mansa", "Barnala", "Muktsar"]]
        ]
      },
      {
        state_id: 5262, uid_prefix: "gwalior_1800", adm_level: 1,
        start_ymd: [1761, 1, 1], end_ymd: [1818, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.maratha_1760,
        zones: [
          ["Gwalior-Chambal (Scindia)", ["Gwalior", "Morena", "Bhind", "Datia", "Shivpuri", "Guna"]],
          ["Sheopur-Kota Frontier (Gwalior)", ["Sheopur", "Baran", "Jhalawar", "Ashoknagar", "Vidisha"]],
          ["Ujjain-Malwa (Gwalior)", ["Ujjain", "Shajapur", "Mandsaur", "Neemuch", "Ratlam", "Dhar"]]
        ]
      },
      {
        state_id: 4807, uid_prefix: "kota_1800", adm_level: 1,
        start_ymd: [1761, 1, 1], end_ymd: [1818, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Kota-Hadoti (1800)", ["Kota", "Bundi"]],
          ["Baran-Shahabad (Kota 1800)", ["Baran", "Jhalawar"]]
        ]
      },
      {
        state_id: 5484, uid_prefix: "alwar_1800", adm_level: 1,
        start_ymd: [1775, 1, 1], end_ymd: [1818, 1, 1], ref_ymd: [1800, 7, 1], source: src_tbl.british_india_hgis,
        zones: [
          ["Alwar-Mewat (1800)", ["Alwar"]],
          ["Tijara-Behror (Alwar 1800)", ["Bharatpur", "Gurgaon"]]
        ]
      },
      {
        state_id: 4128, uid_prefix: "kandy_1600", adm_level: 1, is_island: true,
        start_ymd: [1595, 1, 1], end_ymd: [1766, 2, 14], ref_ymd: [1700, 7, 1], source: src_tbl.sl_hgis,
        zones: [
          ["Kande Nuwara (Kandy)", ["Kandy", "Matale", "Nuwara Eliya", "Kegalle"]],
          ["Uva-Wellassa (Kandy)", ["Badulla", "Monaragala", "Ampara", "Batticaloa"]],
          ["Sabaragamuwa (Kandy)", ["Ratnapura"]],
          ["Matale-Seven Korales (Kandy)", ["Kurunegala", "Anuradhapura", "Polonnaruwa", "Trincomalee"]]
        ]
      },
      {
        state_id: 4128, uid_prefix: "kandy_1800", adm_level: 1, is_island: true,
        start_ymd: [1766, 2, 14], end_ymd: [1815, 3, 2], ref_ymd: [1800, 7, 1], source: src_tbl.sl_hgis,
        zones: [
          ["Kande Nuwara (Kandy)", ["Kandy", "Matale", "Nuwara Eliya", "Kegalle"]],
          ["Uva-Wellassa (Kandy)", ["Badulla", "Monaragala"]],
          ["Sabaragamuwa (Kandy)", ["Ratnapura"]],
          ["Matale-Seven Korales (Kandy)", ["Kurunegala"]]
        ]
      },
      {
        state_id: 5590, uid_prefix: "ceylon_1800", adm_level: 1, is_island: true,
        start_ymd: [1796, 2, 14], end_ymd: [1833, 10, 1], ref_ymd: [1800, 7, 1], source: src_tbl.sl_hgis,
        zones: [
          ["Colombo Maritime District", ["Colombo", "Gampaha", "Kalutara", "Puttalam"]],
          ["Galle-Matara Maritime District", ["Galle", "Matara", "Hambantota"]],
          ["Jaffna-Mannar Maritime District", ["Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullaitivu"]],
          ["Trincomalee-Batticaloa Maritime District", ["Trincomalee", "Batticaloa"]]
        ]
      }
    ];

    for (let i = 0; i < specs_1800.length; i++) {
      await ip.emitPolityZones(add_fn, idx, pool, hist_endo, specs_1800[i], domain_clip);
    }
  };

  let indus_historical_layers = {
    add1800Layers: add1800Layers,
    addMedievalLayers: addMedievalLayers,
    buildDistrictPool: ip.buildDistrictPool,
    dissolve: ip.dissolve,
    polityGeomAt: ip.polityGeomAt,
    snapPolygonToDistricts: ip.snapPolygonToDistricts
  };

  if (typeof global !== "undefined") global.indus_historical_layers = indus_historical_layers;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_historical_layers;
}
