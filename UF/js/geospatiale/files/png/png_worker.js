//Guard clause: Ensure worker thread scripts never execute directly within the renderer DOM thread
if (typeof window !== "undefined" && typeof document !== "undefined") {
  return;
}

let fs = require("fs");
let path = require("path");

let parentPort = null;
let workerData = null;

try {
  let worker_threads = require("worker_threads");
  parentPort = worker_threads.parentPort;
  workerData = worker_threads.workerData;
} catch (e) {}

let is_child_process = (!parentPort && typeof process !== "undefined" && typeof process.send === "function");
let message_port = (parentPort) ? parentPort : ((is_child_process) ? {
  on: (event, callback) => process.on(event, callback),
  postMessage: (data) => process.send(data)
} : null);

let worker_id = (workerData && workerData.worker_id !== undefined) ?
  workerData.worker_id : (process.env.WORKER_ID ? parseInt(process.env.WORKER_ID) : 0);

//Safeguard require against AMD loader pollution in worker
{
  let Module = require("module");
  let original_require = Module.prototype.require;

  Module.prototype.require = function () {
    let saved_amd;
    let saved_define;

    if (typeof global.define !== "undefined" && global.define && global.define.amd) {
      saved_amd = global.define.amd;
      saved_define = global.define;
      try { delete global.define.amd; } catch (e) {}
      global.define = undefined;
    }

    try {
      return original_require.apply(this, arguments);
    } finally {
      if (saved_define !== undefined) {
        global.define = saved_define;
        if (saved_amd !== undefined) global.define.amd = saved_amd;
      }
    }
  };
}

//Bootstrap worker global environment
global.fs = fs;
global.path = path;
global.pngjs = require("pngjs");

try { global.JSON5 = require("json5"); } catch (e) {}
try { global.mathjs = require("mathjs"); } catch (e) {}
try { global.ml_matrix = require("ml-matrix"); } catch (e) {}
try { global.cubic_spline = require("cubic-spline"); } catch (e) {}

//Parse worker_config passed via workerData or GEOPNG_WORKER_CONFIG
let worker_config = (workerData && workerData.worker_config) ? workerData.worker_config : {};
if ((!workerData || !workerData.worker_config) && process.env.GEOPNG_WORKER_CONFIG) {
  try {
    worker_config = JSON.parse(process.env.GEOPNG_WORKER_CONFIG);
  } catch (e) {}
}

//Load core UF dependencies
let root_dir = (worker_config && worker_config.root_dir) ?
  worker_config.root_dir :
  ((workerData && workerData.root_dir) ?
    workerData.root_dir :
    (fs.existsSync(path.join(process.cwd(), "package.json")) ? process.cwd() : path.resolve(__dirname, "../../../../../")));

let loadDirectory = function (rel_dir) {
  let full_dir = path.join(root_dir, rel_dir);
  if (fs.existsSync(full_dir)) {
    let files = fs.readdirSync(full_dir).filter(f => f.endsWith(".js") && !f.includes("worker"));
    for (let i = 0; i < files.length; i++) {
      try {
        require(path.join(full_dir, files[i]));
      } catch (e) {
        console.error(`[GeoWorker ${worker_id}] Failed to require ${path.join(rel_dir, files[i])}:`, e);
      }
    }
  }
};

loadDirectory("UF/js/number");
loadDirectory("UF/js/string");
loadDirectory("UF/js/colour");
loadDirectory("UF/js/file");
loadDirectory("UF/js/object");
loadDirectory("UF/js/array");
loadDirectory("UF/js/blacktraffic");
loadDirectory("UF/js/statistics");
loadDirectory("UF/js/geospatiale/coords");
loadDirectory("UF/js/geospatiale/operations");
loadDirectory("UF/js/geospatiale/files");
loadDirectory("UF/js/geospatiale/files/png");

//Apply background CPU priority and load compute limits (keep GPU disabled inside worker threads)
if (global.GeoPNG && typeof global.GeoPNG.loadComputeLimits === "function")
  global.GeoPNG.loadComputeLimits({ config_path: path.join(root_dir, "common/defines/geopng_compute.json5") });
if (global.GeoPNG && typeof global.GeoPNG.applyBackgroundProcessPriority === "function")
  global.GeoPNG.applyBackgroundProcessPriority();
if (global.GeoPNG && global.GeoPNG.compute_limits && global.GeoPNG.compute_limits.gpu)
  global.GeoPNG.compute_limits.gpu.enabled = false;

//Inject configured host globals
if (worker_config && worker_config.globals && typeof worker_config.globals === "object") {
  let global_keys = Object.keys(worker_config.globals);
  for (let i = 0; i < global_keys.length; i++) {
    let key = global_keys[i];
    global[key] = worker_config.globals[key];
  }
}

let safeRequire = function (mod_path) {
  let full_path = path.isAbsolute(mod_path) ? mod_path : path.join(root_dir, mod_path);
  if (fs.existsSync(full_path)) {
    try {
      require(full_path);
    } catch (err) {
      console.error(`[GeoWorker ${worker_id}] Failed to require ${mod_path}:`, err);
    }
  }
};

//Load configured host bootstrap modules
if (worker_config && Array.isArray(worker_config.bootstrap_modules)) {
  for (let i = 0; i < worker_config.bootstrap_modules.length; i++)
    safeRequire(worker_config.bootstrap_modules[i]);
}

//Load modular generic task definitions from ./tasks/
let loadTasks = function () {
  let tasks_dir = path.join(__dirname, "tasks");
  if (fs.existsSync(tasks_dir)) {
    let files = fs.readdirSync(tasks_dir).filter(f => f.endsWith(".js"));
    for (let i = 0; i < files.length; i++) {
      try {
        require(path.join(tasks_dir, files[i]));
      } catch (err) {
        console.error(`[GeoWorker ${worker_id}] Failed to load task module ${files[i]}:`, err);
      }
    }
  }
};

loadTasks();

//Load configured host task handler modules
if (worker_config && Array.isArray(worker_config.task_modules)) {
  for (let i = 0; i < worker_config.task_modules.length; i++)
    safeRequire(worker_config.task_modules[i]);
}

//Task execution router
let handleTask = async function (task) {
  let task_type = task.type || task.task_type;
  let handler = GeoPNG.tasks?.[task_type];

  if (typeof handler === "function") {
    return await handler(task);
  }

  throw new Error(`Unknown GeoWorker task type: ${task_type}`);
};

//Message receiver
if (message_port) {
  message_port.on("message", async (task) => {
    if (!task) return;

    //Abort request
    if (task.type === "abort") {
      process.exit(0);
    }

    let task_id = task.task_id;
    try {
      let result = await handleTask(task);
      message_port.postMessage({
        result: result,
        success: true,
        task_id: task_id
      });
    } catch (err) {
      message_port.postMessage({
        error: err.message || String(err),
        stack: err.stack,
        success: false,
        task_id: task_id
      });
    }
  });

  //Ensure safe exit if parent port closes, parent process dies, or termination signals arrive
  let parent_pid = (workerData && workerData.parent_pid) ?
    Number(workerData.parent_pid) : (process.env.GEOPNG_PARENT_PID ? parseInt(process.env.GEOPNG_PARENT_PID, 10) : 0);

  let exitWorkerCleanly = () => {
    try {
      if (global.GeoPNG && GeoPNG.native && typeof GeoPNG.native.shutdown === "function")
        GeoPNG.native.shutdown();
    } catch (e) {}
    process.exit(0);
  };

  if (parentPort) {
    parentPort.on("close", exitWorkerCleanly);
  } else if (typeof process !== "undefined" && process.on) {
    process.on("disconnect", exitWorkerCleanly);
    process.on("SIGINT", exitWorkerCleanly);
    process.on("SIGTERM", exitWorkerCleanly);
    process.on("SIGBREAK", exitWorkerCleanly);

    if (parent_pid > 0 && parent_pid !== process.pid) {
      let watchdog_timer = setInterval(() => {
        try {
          process.kill(parent_pid, 0);
        } catch (e) {
          exitWorkerCleanly();
        }
      }, 2000);
      if (typeof watchdog_timer.unref === "function") watchdog_timer.unref();
    }
  }
}
