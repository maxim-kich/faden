const { contextBridge, ipcRenderer } = require("electron");
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld("fadenDesktop", {
  onBeforeClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("workspace:flush", listener);
    return () => ipcRenderer.removeListener("workspace:flush", listener);
  },
  askToClose: (unsaved, files) =>
    invoke("window:askToClose", { unsaved: !!unsaved, files }),
  confirmClose: () => invoke("window:close"),
  stayOpen: () => invoke("window:stay"),
  startDark: process.argv.includes("--faden-dark"),
  flags: process.argv
    .find((a) => a.startsWith("--faden-flags="))
    ?.slice("--faden-flags=".length),
  readSaved: () => invoke("workspace:read"),
  writeBackup: (json) => invoke("backup:write", json),
  newerBackups: () => invoke("backups:newerThanSaved"),
  commitWorkspace: (commit) => invoke("workspace:commit", commit),
  keepRestoreCopy: (copy) => invoke("restoreCopies:keep", copy),
  markRestoreCopyKept: (id) => invoke("restoreCopies:markKept", id),
  discardRestoreCopy: (id) => invoke("restoreCopies:discard", id),
  pruneRestoreCopies: () => invoke("restoreCopies:prune"),
  listRestoreCopies: () => invoke("restoreCopies:list"),
  readRestoreCopy: (id) => invoke("restoreCopies:read", id),
  pickFiles: () => invoke("files:pick"),
  pickFolder: () => invoke("files:folder"),
  saveFile: (handle, content, hash) =>
    invoke("files:save", { handle, content, hash }),
  saveAs: (name, content) => invoke("files:saveAs", { name, content }),
  exportFile: (name, data) => invoke("export:save", { name, data }),
  exportPdf: (name, html) => invoke("export:pdf", { name, html }),
  setFullScreen: (on) => invoke("window:setFullScreen", !!on),
  isFullScreen: () => invoke("window:isFullScreen"),
  onFullScreenChange: (callback) => {
    const listener = (_event, on) => callback(!!on);
    ipcRenderer.on("window:fullScreen", listener);
    return () => ipcRenderer.removeListener("window:fullScreen", listener);
  },
});
