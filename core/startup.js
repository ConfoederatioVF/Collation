//Import modules
let { ipcRenderer } = require("electron");
global.child_process = require("child_process");
global.electron = require("electron");
global.electron_remote = require("@electron/remote");
global.exec = require("child_process").exec;
global.fs = require("fs");
global.JSON5 = require("json5");
global.net = require("net");
global.path = require("path");
global.util = require("util");

//Save node require
global.node_require = require;

//Safeguard Node.js require against AMD loader pollution (e.g. Monaco define.amd breaking UMD modules like decimal.js in mathjs)
{
  let Module = require("module");
  let original_require = Module.prototype.require;

  Module.prototype.require = function () {
    //Declare local instance variables
    let saved_amd;
    let saved_define;

    if (typeof global.define !== "undefined" && global.define && global.define.amd) {
      saved_amd = global.define.amd;
      saved_define = global.define;
      try { delete global.define.amd; } catch (e) {}
      global.define = undefined;
      if (typeof window !== "undefined") {
        try { delete window.define.amd; } catch (e) {}
        window.define = undefined;
      }
    }

    //Function body
    try {
      return original_require.apply(this, arguments);
    } finally {
      if (saved_define !== undefined) {
        global.define = saved_define;
        if (saved_amd !== undefined) global.define.amd = saved_amd;
        if (typeof window !== "undefined") {
          window.define = saved_define;
          if (saved_amd !== undefined) window.define.amd = saved_amd;
        }
      }
    }
  };
}

//Helper for lazy loading heavy non-startup modules on demand
function lazyGlobal (prop_name, require_path, sub_prop) {
  let cached;
  Object.defineProperty(global, prop_name, {
    get: function () {
      if (!cached) {
        let node_req = global.node_require || require;
        let mod = node_req(require_path);
        cached = (sub_prop) ? mod[sub_prop] : mod;
      }
      return cached;
    },
    set: function (val) {
      cached = val;
    },
    configurable: true,
    enumerable: true
  });
}

//Lazy load pipeline and heavy math/DOM dependencies on demand
lazyGlobal("cubic_spline", "cubic-spline");
lazyGlobal("geotiff", "geotiff");
lazyGlobal("JSDOM", "jsdom", "JSDOM");
lazyGlobal("mathjs", "mathjs");
lazyGlobal("ml_matrix", "ml-matrix");
lazyGlobal("netcdfjs", "netcdfjs");
lazyGlobal("pngjs", "pngjs");
lazyGlobal("polylabel", "polylabel");
lazyGlobal("puppeteer", "puppeteer");

global.h1 = "./histmap/1.data_raw/";
global.h2 = "./histmap/2.data_cleaning/";
global.h3 = "./histmap/3.data_transform/";
global.h4 = "./histmap/4.data_exports/";
global.h5 = "./histmap/5.data_visualisation/";

global.l1d = "./livemap/1.workers/dashboard/";
global.l1e = "./livemap/1.workers/types/economics/";
global.l1m = "./livemap/1.workers/types/military/";
global.l1p = "./livemap/1.workers/types/politics/";
global.l2 = "./livemap/2.ontology/";
global.l3e = "./livemap/3.models/economics/";
global.l3m = "./livemap/3.models/military/";
global.l3p = "./livemap/3.models/politics/";
global.l4e = "./livemap/4.view/economics/";
global.l4m = "./livemap/4.view/military/";
global.l4p = "./livemap/4.view/politics/";

//Initialise functions
{
  global.initialiseGlobal = function () {
		//KEEP AT TOP! Make sure file paths exist
		{
			if (!fs.existsSync("./saves/")) fs.mkdirSync("./saves/");
			loadSettings();
			if (global.Geospatiale) Geospatiale.default_user_agent = "Naissance HGIS";
			if (global.History) History.default_date_provider = () => global.main?.date;
			if (global.NWM && typeof NWM.configureGeoWorkers === "function") {
				NWM.configureGeoWorkers({ ipc_telemetry_channel: "training:telemetry" });
			} else if (global.GeoPNG && typeof GeoPNG.loadComputeLimits === "function") {
				GeoPNG.loadComputeLimits({ config_path: path.join(process.cwd(), "common/defines/geopng_compute.json5") });
			}
		}
		
		//Initialise global.scene
		global.scene = new ve.Scene({
			map_component: new ve.Map(undefined, {
				onmapload: (v) => initialiseMap(v)
			})
		});
  };
	
	global.initialiseMap = function () {
		global.map = scene.map_component.map;
		global.map_component = scene.map_component;
		
		//Declare global variables
		global.main_navbar = new UI_Navbar();
		global.main = {
			hierarchy: {},
			interfaces: {
				//Leftbar
				leftbar_ui: new UI_Leftbar(),
				
				//Rightbar
				edit_brush_keyframes: new UI_BrushKeyframes(),
				edit_selected_geometries_ui: new UI_EditSelectedGeometries(),
				mapmodes_ui: new UI_Mapmodes(),
				wiki_ui: new UI_Wiki(),
				
				//Topbar
				date_ui: new UI_DateMenu(),
				navbar: global.main_navbar,
			},
			_layers: { //Layers which are not appended to the map but kept internally
				province_layers: [], //Array of all current naissance.Layers that are flagged as 'provinces'
				provinces: new maptalks.VectorLayer("province_layer", [], { hitDetect: true, interactive: false })
			},
			layers: {
				//Foreground layers
				overlay_layer: new maptalks.VectorLayer("overlay_layer", [], { hitDetect: true, interactive: true, zIndex: 10001 }),
				cursor_layer: new maptalks.VectorLayer("cursor_layer", [], { hitDetect: false, interactive: false, zIndex: 10000 }),
				
				//Background layers
				overlay_label_layer: new maptalks.VectorLayer("overlay_label_layer", [], {
					hitDetect: true,
					interactive: true,
					zIndex: 7
				}),
				label_layer: new maptalks.VectorLayer("label_layer", [], {
					collision: true,
					collisionDelay: 250,
					forceRenderOnMoving: true,
					forceRenderOnRotating: true,
					forceRenderOnZooming: true,
					
					hitDetect: false,
					interactive: false,
					zIndex: 6
				}),
				selection_layer: new maptalks.VectorLayer("selection_layer", [], { hitDetect: false, interactive: false, zIndex: 5 }),
				entity_layer: new maptalks.VectorLayer("entity_layer", [], {
					hitDetect: true,
					interactive: true,
					zIndex: 3
				}),
				group_tile_layers: new maptalks.GroupTileLayer("group_tile_layers", [], { zIndex: -10000 }) //Tile layers must be at bottom
			},
			map: map,
			renderer: new naissance.Renderer(map),
			settings: {},
			user: {
				_mapmodes: {},
				mapmodes: []
			}
		};
		
		if (!global.naissance) global.naissance = {};
		main.map.settings = {
			autoload_last_date: true
		};
		UI_Settings.loadSettings();
		main.user.brush = new naissance.Brush();
		naissance.Action.initialise();
		
		//1.1. Append all layers to map
		Object.iterate(main.layers, (local_key, local_value) => local_value.addTo(map));
		
		//1.2. Add event handlers to map
		//mousedown
		let mousedown_dictionary = ["left_click", "middle_click", "right_click"];
		map_component.on("mousedown", (e) => {
			for (let i = 0; i < mousedown_dictionary.length; i++)
				delete HTML[mousedown_dictionary[i]];
			HTML[mousedown_dictionary[e.domEvent.which - 1]] = true;
		});
		
		//mouseup
		map_component.on("mouseup", (e) => {
			for (let i = 0; i < mousedown_dictionary.length; i++)
				delete HTML[mousedown_dictionary[i]];
		});

		//Ctrl key disables map scroll-wheel zoom while held
		document.addEventListener("keydown", (e) => {
			if (e.keyCode === 17 && global.map?.scrollWheelZoom) {
				try { global.map.scrollWheelZoom.disable(); } catch (err) { console.error(err); }
			}
		});
		document.addEventListener("keyup", (e) => {
			if (e.keyCode === 17 && global.map?.scrollWheelZoom) {
				try { global.map.scrollWheelZoom.enable(); } catch (err) { console.error(err); }
			}
		});
		
		//2. Set aliases
		main.brush = main.user.brush;
		
		//3. Set date
		UI_DateMenu.setDate(Date.getCurrentDate());
		
		//4. Set social media activity
		{
			discordRPC.updateActivity({
				details: "Default Savefile",
				state: "Idling"
			});
		}
	};
	
	global.loadSettings = function () {
		//Try to read from svea_settings.json if possible
		if (fs.existsSync("svea_settings.json")) {
			global.svea_settings = JSON.parse(fs.readFileSync("svea_settings.json", "utf8"));
		} else {
			console.warn(`svea_settings.json is not defined. API secrets and processes will not be processed.`);
		}
	};

  function trackPerformance () {
    //Declare local instance variables
		let { ipcRenderer } = require('electron');
    let frame_count = 0;
		let last_time = performance.now();

		//Track FPS
    function trackFPS() {
      frame_count++;
			let now = performance.now();

      //Report back to the main process once per second
      if (now - last_time >= 1000) {
        ipcRenderer.send('update-fps', frame_count);
        frame_count = 0;
        last_time = now;
      }

      //Keep the loop going
      requestAnimationFrame(trackFPS);
    }

    //Start the counter
    trackFPS();
  }
}

//Startup process
{
	global.is_naissance = true;
	ve.start({
		ignored_directories: ["node_modules", "saves", "temp_jobs", "data_raw", "uud", "backups", "archives"],
		ignored_directory_substrings: ["_rasters", "rasters_"],
		//Accepts wildcards (*), exclusionary patterns (!), and folders/file paths
		load_files: [
			"common",
			"!core/preload.js",
			"!core/startup.js",
			"!core/archives",
			"core",
			"core/framework/brush",
			"core/framework/actions",
			"!core/ui/rightbar/ui_wiki.css",
			"histmap",
			"!histmap/1.data_raw",
			"!histmap/2.data_cleaning/population_GHSL/adjust_modern_substrata.js",
			"!histmap/2.data_cleaning/population_Stadester/config/build_municipal_boundary_index.js",
			"!histmap/2.data_cleaning/subadmin_Atlas",
			"!histmap/3.data_transform/age_sex_counterfactuals/archives",
			"!histmap/3.data_transform/rSNA_Eoscala",
			"!histmap/**/scripts",
			"!histmap/**/_rasters",
			"!histmap/**/stadester_*_rasters",
			"!histmap/**/velkscala_*_rasters",
			"!histmap/**/rasters*",
			"!scratch/",
			"!tests/",
			"!core/process/workers/process_worker.js",
			"!UF/js/geospatiale/files/png/png_worker.js",
			"!UF/js/vercengen/db/NDJSON_worker.js",
			"!**/archives/**",
			"livemap",
		],
		special_function: function () {
			try {
				initialiseGlobal();	
			} catch (e) {
				console.error(e);
			}	
		}
	});

  trackPerformance();
  
  //Register lifecycle abort hooks for child workers and tasks
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", () => {
      if (global.GeoPNG && typeof GeoPNG.terminateAllWorkers === "function")
        GeoPNG.terminateAllWorkers();
    });
    window.addEventListener("unload", () => {
      if (global.GeoPNG && typeof GeoPNG.terminateAllWorkers === "function")
        GeoPNG.terminateAllWorkers();
    });
  }
  if (typeof process !== "undefined") {
    process.on("exit", () => {
      if (global.GeoPNG && typeof GeoPNG.terminateAllWorkers === "function")
        GeoPNG.terminateAllWorkers();
    });
  }
}