# Local LLM Studio: Windows app

Builds `LocalLLMStudio-Setup.exe`, a normal Windows installer. The installed app opens in
its own window, and nothing else needs to be installed first: Python and the backend are inside it.
You still need Ollama and/or LM Studio for the models.

## What is inside

| Part          | From                                                                |
| ------------- | ------------------------------------------------------------------- |
| Window        | Electron (`src/main.mjs`)                                           |
| Python 3.11.9 | python.org "embeddable" package + the backend's core packages + pip |
| Backend       | `../llm-backend` (app code, migrations)                             |
| Frontend      | `../llm-frontend` (built)                                           |

**Not included** (kept out of the core install on purpose): torch and the voice packages, and all
models. Extras (voice, translate, documents, ...) install from the app into the data folder,
`<data folder>\python-extras\cp311`, not into the bundled Python: a new install or an update
replaces the app's folder but keeps them. The bundled Python's `sitecustomize.py` (written by
`prepare-resources`) adds that folder, which the shell names in `EXTRAS_DIR`. Voice models
download from Settings > Voice.

After a new install, the window clears its HTTP cache once when the installed page changed, so an
old page is never shown.

User data stays in the same place as with `start.bat`: `%APPDATA%\LocalLLMStudio`, or the folder
chosen in Settings > Data. So the installed app and a `start.bat` copy share the same chats.

## Build (on Windows)

Prerequisites: Node 22.13+, pnpm, and the `llm-backend` venv (Python 3.11; see its README). The
venv is used only to run pip.

```bat
cd llm-desktop
pnpm install
pnpm prepare-resources    :: downloads Python 3.11.9 embeddable, installs packages, builds the frontend
pnpm start                :: optional: try it without installing
pnpm dist                 :: writes dist\LocalLLMStudio-Setup.exe (fixed name for the download page)
```

Copy the `.exe` to the other PC and run it. It installs for the current user only, so no
administrator rights are needed. You can choose the folder, and it creates Start menu and desktop
shortcuts.

## In the app

- A tray icon (Open / Quit). Closing the window keeps the app in the tray; change it in
  Settings > Desktop app, where you can also start it with Windows and set the mic shortcut
  (default Ctrl+Alt+M).
- The first start shows a short setup: which model apps are running, the GPU, and the optional
  parts (voice, Knowledge, Lao translation), each installed only when you press Install.
- Uninstalling asks whether to delete your data too; the default keeps it.

## Notes

- **Not code-signed.** Windows SmartScreen shows "Windows protected your PC" the first time. Click
  **More info**, then **Run anyway**. A code-signing certificate is needed to remove this warning.
- **The app server log** is in `%APPDATA%\Local LLM Studio\logs\backend.log`.
- **If the backend is already running** (for example from `start.bat`), the app uses it instead of
  starting a second one.
- **Security:** the window has no Node.js access. It may use the microphone only on the app's own
  address, and links to other sites open in your normal browser.
- **Uninstalling** keeps your chats and models (they are in the data folder, not the install
  folder).
