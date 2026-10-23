// The only bridge between the window and the desktop shell. The page gets these five functions
// and nothing else: no Node, no ipcRenderer, no arbitrary channels.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  /** The global mic shortcut was pressed. Returns a function that stops listening. */
  onMicToggle(callback) {
    const handler = () => callback();
    ipcRenderer.on("mic-toggle", handler);
    return () => ipcRenderer.removeListener("mic-toggle", handler);
  },
  /** Settings changed: the shell reads them from the app server and applies them. */
  applySettings() {
    return ipcRenderer.invoke("desktop:apply");
  },
  /** The wake phrase was heard (Phase 13): bring the window to the front. */
  show() {
    return ipcRenderer.invoke("desktop:show");
  },
  /** Windows' own folder picker: the path the user chose, or null (a project's folder). */
  pickFolder() {
    return ipcRenderer.invoke("desktop:pick-folder");
  },
  /** Back up, then open the downloaded and checked update installer (never runs silently). */
  openInstaller() {
    return ipcRenderer.invoke("desktop:open-installer");
  },
});
