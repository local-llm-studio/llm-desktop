// Local LLM Studio desktop shell.
//
// Starts the bundled backend (Python 3.11 + llm-backend) as a child process, waits for
// GET /api/health, then shows the app in a window at http://127.0.0.1:<port>. The window is a
// normal web page with no Node access; it may only use the microphone, only on the app's own
// address, and links to other sites open in the default browser. Quitting stops the backend.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, Tray, app, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, session, shell } from "electron";

const HERE = dirname(fileURLToPath(import.meta.url));
// Packaged: resources next to app.asar. Development: llm-desktop/build from prepare-resources.
const RESOURCES = app.isPackaged ? process.resourcesPath : join(HERE, "..", "build");
const PYTHON = join(RESOURCES, "python", "python.exe");
const BACKEND_DIR = join(RESOURCES, "backend");
const FRONTEND_DIST = join(RESOURCES, "frontend");
const START_TIMEOUT_MS = 90_000;
const MAX_SHARE_CHOICES = 12; // screens and windows offered when a page asks to share the screen
// Icons: packaged next to the resources, in development from build-resources/.
const ICONS = app.isPackaged ? join(process.resourcesPath, "icons") : join(HERE, "..", "build-resources");
// Started by Windows at sign-in (Settings > Desktop): stay in the tray until clicked.
const START_HIDDEN = process.argv.includes("--hidden");

let backend = null; // child process we started (null when another instance's backend is used)
let window = null;
let quitting = false;
let tray = null;
let appOrigin = null;
let closeToTray = true;
let quitConfirmed = false; // Quit was chosen while a model was training (or nothing was training)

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

/** A new install or update could still show the old page from the HTTP cache (the window has no
 * reload key): the cache is cleared once whenever the installed page changes (its asset names
 * change with every frontend build). */
async function clearCacheOnNewBuild() {
  try {
    const built = createHash("sha256").update(readFileSync(join(FRONTEND_DIST, "index.html"))).digest("hex");
    const mark = join(app.getPath("userData"), "last-page.txt");
    const last = existsSync(mark) ? readFileSync(mark, "utf8") : null;
    if (built !== last) {
      await session.defaultSession.clearCache();
      writeFileSync(mark, built);
    }
  } catch (e) {
    log(`clearing the cache failed: ${e.message}\n`);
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
    // extras go to the data folder, not into the bundled Python: a new install or an update
    // replaces the app's folder, and they would have to be downloaded again (sitecustomize.py)
    const extrasDir = join(dataDir(), "python-extras", "cp311");
    const pip = `"${PYTHON}" -m pip install --upgrade --target "${extrasDir}"`;
    const env = {
      ...process.env,
      FRONTEND_DIST,
      PYTHONNOUSERSITE: "1", // ignore packages installed in the user's own Python
      PYTHONUTF8: "1",
      LLS_DESKTOP: "1", // on Settings > Restart backend, this shell starts it again (exit code 75)
      EXTRAS_DIR: extrasDir,
      VOICE_INSTALL_COMMAND: `${pip} faster-whisper transformers torch numpy huggingface-hub uroman`,
      RAG_INSTALL_COMMAND: `${pip} sqlite-vec pypdf defusedxml`,
      AGENT_INSTALL_COMMAND: `${pip} send2trash`,
      TRANSLATE_INSTALL_COMMAND: `${pip} ctranslate2 sentencepiece huggingface-hub`,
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
  // Only the microphone (voice input) and notifications (a scheduled training finished or did not
  // start), and only for the app's own page.
  const PERMISSIONS = new Set(["media", "notifications"]);
  const allowed = (permission, url) => PERMISSIONS.has(permission) && typeof url === "string" && url.startsWith(origin);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    allowed(permission, requestingOrigin + "/"),
  );
  // Share screen (Look page): Electron has no picker of its own on Windows, so the user picks a
  // screen or a window here. Only for the app's own page; nothing is shared without a choice.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!(request.securityOrigin + "/").startsWith(origin) || !request.videoRequested) return callback(null);
    try {
      const all = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
      const sources = all.filter((s) => s.name).slice(0, MAX_SHARE_CHOICES);
      if (!sources.length) return callback(null);
      const { response } = await dialog.showMessageBox(window ?? undefined, {
        type: "question",
        title: "Share screen",
        message: "What should the app see?",
        buttons: [...sources.map((s) => s.name.slice(0, 80)), "Cancel"],
        cancelId: sources.length,
        defaultId: 0,
      });
      callback(response < sources.length ? { video: sources[response] } : null);
    } catch {
      callback(null);
    }
  });
}

function showWindow() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Read the desktop settings from the app server and apply them (also called from the page). */
async function applySettings() {
  let values = {};
  try {
    values = (await (await fetch(`${appOrigin}/api/settings`)).json()).values ?? {};
  } catch {
    return { shortcut: null, shortcutOk: false };
  }
  closeToTray = values["desktop.close_to_tray"] !== false;
  if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: values["desktop.start_with_windows"] === true, args: ["--hidden"] });
  }
  globalShortcut.unregisterAll();
  const shortcut = values["desktop.mic_shortcut"] || "";
  let shortcutOk = true;
  if (shortcut) {
    // register() returns false when Windows or another program already uses the combination.
    shortcutOk = globalShortcut.register(shortcut.replace("Ctrl", "CommandOrControl"), () => {
      showWindow();
      window?.webContents.send("mic-toggle");
    });
  }
  return { shortcut, shortcutOk };
}

function createTray() {
  const icon = nativeImage.createFromPath(join(ICONS, "tray.png"));
  tray = new Tray(icon);
  tray.setToolTip("Local LLM Studio");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Local LLM Studio", click: showWindow },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
  tray.on("click", showWindow);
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
    icon: join(ICONS, "icon.png"),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(HERE, "preload.cjs"),
    },
  });
  // Closing the window keeps the app in the tray (Settings > Desktop); Quit is in the tray menu.
  window.on("close", (event) => {
    if (!quitting && closeToTray && tray) {
      event.preventDefault();
      window.hide();
    }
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
  window.once("ready-to-show", () => {
    if (!START_HIDDEN) window.show();
  });
  window.on("closed", () => (window = null));
  void window.loadURL(origin + "/");
}

// The page may ask the shell to apply settings; only the app's own page, nothing else.
ipcMain.handle("desktop:apply", (event) => {
  if (!appOrigin || !event.senderFrame?.url.startsWith(appOrigin)) return { shortcut: null, shortcutOk: false };
  return applySettings();
});

// The wake phrase was heard: show the window; only the app's own page may ask.
ipcMain.handle("desktop:show", (event) => {
  if (!appOrigin || !event.senderFrame?.url.startsWith(appOrigin)) return false;
  showWindow();
  return true;
});

// A project's folder: Windows' folder picker, only for the app's own page. It returns the chosen
// path only; the app server checks it like an Agent folder when it is saved.
ipcMain.handle("desktop:pick-folder", async (event) => {
  if (!appOrigin || !event.senderFrame?.url.startsWith(appOrigin)) return null;
  const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
  const picked = await dialog.showOpenDialog(owner, { properties: ["openDirectory"] });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
});

// Update: the app server backs everything up and names the verified installer; the shell opens
// it only if it is the expected file inside DATA_DIR/updates, then quits so it can be replaced.
ipcMain.handle("desktop:open-installer", async (event) => {
  if (!appOrigin || !event.senderFrame?.url.startsWith(appOrigin)) return { opened: false };
  const res = await fetch(`${appOrigin}/api/updates/prepare`, { method: "POST" });
  if (!res.ok) return { opened: false, error: (await res.json().catch(() => null))?.error?.code ?? "UNKNOWN" };
  const { installer } = await res.json();
  const updates = join(dataDir(), "updates");
  const inside = installer.toLowerCase().startsWith(updates.toLowerCase() + "\\");
  if (!inside || !installer.endsWith("LocalLLMStudio-Setup.exe")) return { opened: false, error: "UPDATE_BAD_SOURCE" };
  const failed = await shell.openPath(installer);
  if (failed) return { opened: false, error: "UPDATE_OPEN_FAILED" };
  setTimeout(() => app.quit(), 1500);
  return { opened: true };
});

/** The training job of the app server, when one is running (else null). */
async function trainingJob() {
  try {
    const job = (await (await fetch(`${appOrigin}/api/training`)).json()).job;
    return job && ["running", "stopping"].includes(job.status) ? job : null;
  } catch {
    return null; // the server does not answer: nothing to protect
  }
}

/** Quit, after asking when a model is training: the run stops with the app and loses what it
 * learned since its last checkpoint (before the first one, all of it). */
async function confirmQuit() {
  const job = await trainingJob();
  if (job) {
    showWindow();
    const { response } = await dialog.showMessageBox(window ?? undefined, {
      type: "warning",
      buttons: ["Keep training", "Quit anyway"],
      defaultId: 0,
      cancelId: 0,
      title: "Local LLM Studio",
      message: `${job.ai_name} is training (${job.run}).`,
      detail: "Quitting stops the training. What it learned since the last checkpoint is lost; a run with no checkpoint yet has to start again.",
    });
    if (response !== 1) return;
  }
  quitConfirmed = true;
  app.quit();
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
  app.on("second-instance", showWindow);

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Windows shows a page's notifications under this id (the installer's shortcut carries it)
    if (process.platform === "win32") app.setAppUserModelId("local.llmstudio.desktop");
    await clearCacheOnNewBuild();
    try {
      const port = await startBackend();
      await waitForHealth(port);
      const origin = `http://127.0.0.1:${port}`;
      appOrigin = origin;
      lockDown(origin);
      createTray();
      createWindow(origin);
      await applySettings();
    } catch (e) {
      dialog.showErrorBox("Local LLM Studio could not start", `${e.message}\n\nLog: ${logFile()}`);
      stopBackend();
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    if (!quitConfirmed && appOrigin && backend) {
      // quitting stops the app server, and a training run with it: ask first
      event.preventDefault();
      void confirmQuit();
      return;
    }
    quitting = true;
    globalShortcut.unregisterAll();
    stopBackend();
  });
  app.on("window-all-closed", () => {
    if (!tray) app.quit(); // with a tray the app keeps running until Quit
  });
}
