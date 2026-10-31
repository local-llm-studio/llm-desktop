# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Windows installer for **Local LLM Studio**: Electron wraps the existing backend
(`../llm-backend`) and frontend (`../llm-frontend`). Do not put app logic here. Spec:
`../PROMPT.md` ("Packaging-ready requirements").

## Commands

```bat
pnpm install
pnpm prepare-resources   :: build/ = embeddable Python 3.11.9 + core packages + backend code + frontend dist
pnpm start               :: run Electron against build/ without installing
pnpm pack                :: unpacked app in dist/win-unpacked (quick check)
pnpm dist                :: NSIS installer dist/LocalLLMStudio-Setup.exe (fixed name: the download page links to releases/latest/download/LocalLLMStudio-Setup.exe)
```

pnpm 10 skips install scripts. `pnpm-workspace.yaml` allows Electron's, and if
`node_modules/electron/dist/electron.exe` is missing, run `node node_modules/electron/install.js`.

## How it works

- `scripts/prepare-resources.mjs`:
  - Downloads `python-3.11.9-embed-amd64.zip` into `build-cache/`. 3.11.9 is the last 3.11 release
    with Windows binaries.
  - Rewrites `python311._pth` (site-packages, `..\backend`, `import site`).
  - Installs `[project] dependencies` from `llm-backend/pyproject.toml` plus pip as cp311
    win_amd64 wheels with the backend venv's pip (`--target`), copies the backend code, builds
    the frontend, then smoke-tests an import.
  - Torch and the voice extra are never bundled.
- `src/main.mjs`:
  - A single-instance lock. Spawns `python.exe -m app.main` with `FRONTEND_DIST`,
    `PYTHONNOUSERSITE=1` and `VOICE_INSTALL_COMMAND` (so the voice banner shows the pip command
    for the bundled Python).
  - Reads the port from the log line `Open http://127.0.0.1:<port>`. If the backend reports
    "already running", it uses the port in `DATA_DIR/runtime.json` (same DATA_DIR resolution as
    the backend: env, then `%APPDATA%\LocalLLMStudio\data-location.json`, then default).
  - Waits for `/api/health`, then loads `http://127.0.0.1:<port>/`. That origin is accepted by the
    backend's OriginGuard.
  - Security settings: contextIsolation, sandbox, no nodeIntegration, mic and notification
    permissions only for the app origin (notifications: a scheduled training ended or did not
    start; `setAppUserModelId` so Windows shows them), other URLs go to `shell.openExternal`,
    no navigation away.
  - Kills the backend on quit.
- electron-builder config is in `package.json` (`build`): NSIS, per-user, not signed,
  extraResources `python/`, `backend/` and `frontend/`.

- Phase 7 additions (`src/main.mjs`, `src/preload.cjs`):
  - Tray (Open / Quit); closing the window hides it when "Close to tray" is on.
  - Start with Windows (`setLoginItemSettings`, started with `--hidden`: tray only).
  - Global mic shortcut (default Ctrl+Alt+M; `globalShortcut.register` false = conflict, shown
    in Settings > Desktop). The page gets only `window.desktop` from the preload:
    `onMicToggle`, `applySettings` (reads `/api/settings`), `openInstaller` (asks
    `/api/updates/prepare` for a backup and the verified installer, opens it only if it is
    `DATA_DIR/updates/<v>/LocalLLMStudio-Setup.exe`, then quits).
  - Quit kills the backend's whole process tree (`taskkill /T`), so Agent commands stop too.
  - `build-resources/`: icons (generated) and `installer.nsh` (uninstall asks whether to delete
    `%APPDATA%\LocalLLMStudio`, default No; not asked during updates). `electronDist` points at
    `node_modules/electron/dist`, so builds do not download Electron again.
  - `pnpm checksums` writes `dist/SHA256SUMS` for the release.
- Running the built app from a VS Code terminal: VS Code sets `ELECTRON_RUN_AS_NODE=1`, which makes
  Electron exit at once. Unset it first (`env -u ELECTRON_RUN_AS_NODE …`).

## Rules

- No network calls from the shell except what the backend already does. The Python download
  happens only in `prepare-resources`, at build time.
- Never add `Co-Authored-By: Claude` to commits. This folder is committed in the
  `D:\local-llm-studio` repo; there is no separate GitHub repo unless the user asks.
