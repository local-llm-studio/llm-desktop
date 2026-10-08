// Local LLM Studio desktop shell.
//
// Starts the bundled backend (Python 3.11 + llm-backend) as a child process, waits for
// GET /api/health, then shows the app in a window at http://127.0.0.1:<port>. The window is a
// normal web page with no Node access; it may only use the microphone, only on the app's own
// address, and links to other sites open in the default browser. Quitting stops the backend.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, app, dialog, session, shell } from "electron";

const HERE = dirname(fileURLToPath(import.meta.url));
// Packaged: resources next to app.asar. Development: llm-desktop/build from prepare-resources.
const RESOURCES = app.isPackaged ? process.resourcesPath : join(HERE, "..", "build");
const PYTHON = join(RESOURCES, "python", "python.exe");
const BACKEND_DIR = join(RESOURCES, "backend");
const FRONTEND_DIST = join(RESOURCES, "frontend");
const START_TIMEOUT_MS = 90_000;

let backend = null; // child process we started (null when another instance's backend is used)
let window = null;
let quitting = false;

function logFile() {
  const dir = app.getPath("logs");
  mkdirSync(dir, { recursive: true });
  return join(dir, "backend.log");
}

function log(text) {
  try {
    appendFileSync(logFile(), text);
  } catch {
    // logging must never stop the app
  }
}

/** DATA_DIR as the backend resolves it: env, then the folder chosen in Settings, then default. */
function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const base = join(process.env.APPDATA ?? app.getPath("appData"), "LocalLLMStudio");
  try {
    const chosen = JSON.parse(readFileSync(join(base, "data-location.json"), "utf8")).data_dir;
    if (chosen) return chosen;
  } catch {
    // no folder chosen in Settings
  }
  return base;
}

function runningPort() {
  try {
    return JSON.parse(readFileSync(join(dataDir(), "runtime.json"), "utf8")).port;
  } catch {
    return null;
  }
}

/** Start the backend; resolves with its port (or the port of one that is already running). */
function startBackend() {
  return new Promise((resolve, reject) => {
    if (!existsSync(PYTHON)) return reject(new Error(`Bundled Python not found: ${PYTHON}`));
    const env = {
      ...process.env,
      FRONTEND_DIST,
      PYTHONNOUSERSITE: "1", // ignore packages installed in the user's own Python
      PYTHONUTF8: "1",
      VOICE_INSTALL_COMMAND: `"${PYTHON}" -m pip install faster-whisper transformers torch numpy huggingface-hub`,
      RAG_INSTALL_COMMAND: `"${PYTHON}" -m pip install sqlite-vec pypdf defusedxml`,
      AGENT_INSTALL_COMMAND: `"${PYTHON}" -m pip install send2trash`,
      TRANSLATE_INSTALL_COMMAND: `"${PYTHON}" -m pip install ctranslate2 sentencepiece huggingface-hub`,
    };
    const child = spawn(PYTHON, ["-m", "app.main"], { cwd: BACKEND_DIR, env, windowsHide: true });
    backend = child;
    let settled = false;
    let tail = "";
    const onOutput = (chunk) => {
      const text = chunk.toString();
      log(text);
      tail = (tail + text).slice(-4000);
      const port = text.match(/Open http:\/\/127\.0\.0\.1:(\d+)/);
      if (port && !settled) {
        settled = true;
        resolve(Number(port[1]));
      }
    };
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.on("exit", (code) => {
      backend = null;
      if (settled) {
        if (!quitting) {
          dialog.showErrorBox("Local LLM Studio", `The app server stopped (code ${code}). See ${logFile()}`);
          app.quit();
        }
        return;
      }
      settled = true;
      // Another copy of the backend (e.g. started with start.bat) holds the data folder: use it.
      if (/already running/i.test(tail) && runningPort()) return resolve(runningPort());
      reject(new Error(`The app server could not start (code ${code}).\n\n${tail.slice(-1500)}`));
    });
  });
}

async function waitForHealth(port) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`The app server did not answer within ${START_TIMEOUT_MS / 1000} s.`);
}

function lockDown(origin) {
  // Only the microphone, and only for the app's own page (voice input).
  const allowed = (permission, url) => permission === "media" && typeof url === "string" && url.startsWith(origin);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    allowed(permission, requestingOrigin + "/"),
  );
}

function createWindow(origin) {
  window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 720,
    minHeight: 500,
    show: false,
    backgroundColor: "#0f161d",
    title: "Local LLM Studio",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const external = (url) => /^https?:\/\//i.test(url) && !url.startsWith(origin);
  // New windows (target=_blank links) open in the default browser; nothing else opens.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (external(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault();
      if (external(url)) void shell.openExternal(url);
    }
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => (window = null));
  void window.loadURL(origin + "/");
}

function stopBackend() {
  if (!backend || backend.exitCode !== null) return;
  if (process.platform === "win32") {
    // The whole tree: a command started by Agent mode must not outlive the app.
    spawn("taskkill", ["/PID", String(backend.pid), "/T", "/F"], { windowsHide: true });
  } else {
    backend.kill();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      const port = await startBackend();
      await waitForHealth(port);
      const origin = `http://127.0.0.1:${port}`;
      lockDown(origin);
      createWindow(origin);
    } catch (e) {
      dialog.showErrorBox("Local LLM Studio could not start", `${e.message}\n\nLog: ${logFile()}`);
      stopBackend();
      app.quit();
    }
  });

  app.on("before-quit", () => {
    quitting = true;
    stopBackend();
  });
  app.on("window-all-closed", () => app.quit());
}
