import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  nativeTheme,
  session,
  shell,
  systemPreferences,
} from "electron";
import { readFile, mkdir, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ORIGIN, registerPageScheme, servePage } from "./page.js";
import { FileBroker } from "./files.js";
import { HistoryFiles } from "./history.js";
import { RestoreCopyFiles } from "./restoreCopies.js";
import { BackupFiles } from "./backups.js";
import { atomicWrite } from "../server/storage.js";
import { registerExport } from "./export.js";
const here = path.dirname(fileURLToPath(import.meta.url));
// Electron names the data folder after the app: "Faden".
if (process.env.FADEN_USER_DATA)
  app.setPath("userData", path.resolve(process.env.FADEN_USER_DATA));
registerPageScheme();
const origin = ORIGIN;
let win, broker;
/** The page in the window saved the old way. */
let pageSavedAsBefore = false;
let canClose = false;
let quitting = false;
// The writer closed Faden although a save never finished.
let closedAnyway = false;
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (
      event.sender !== win?.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      !event.senderFrame.url.startsWith(origin + "/")
    )
      throw new Error("Only the writing window can call this operation.");
    return fn(...args);
  });
}
async function boot() {
  // One app per data folder: a second copy saving the same workspace and
  // history could remove records the first one still refers to.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  await app.whenReady();
  const dataDir = app.getPath("userData");
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  broker = new FileBroker(dataDir);
  await broker.load();
  servePage(path.join(here, "../dist"));
  // Nothing is ever granted but the microphone, without the camera, to the
  // writing page itself, for dictation. macOS asks the writer, once.
  session.defaultSession.setPermissionRequestHandler(
    async (contents, permission, answer, { mediaTypes, isMainFrame }) => {
      const microphone =
        permission === "media" &&
        mediaTypes?.length === 1 &&
        mediaTypes[0] === "audio" &&
        contents === win?.webContents &&
        isMainFrame &&
        contents.getURL().startsWith(origin + "/");
      answer(
        microphone &&
          (process.platform !== "darwin" ||
            (await systemPreferences
              .askForMediaAccess("microphone")
              .catch(() => false))),
      );
    },
  );
  handle("window:setFullScreen", (on) => win.setFullScreen(on === true));
  handle("window:isFullScreen", () => win.isFullScreen());
  handle("window:askToClose", async ({ unsaved, files }) => {
    const [file, ...others] = new Set(files);
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      message: unsaved
        ? "Your latest changes aren’t saved yet"
        : !others.length && Object.hasOwn(broker.handles, file)
          ? `“${path.basename(broker.handles[file])}” on your computer isn’t saved yet`
          : "One or more files on your computer aren’t saved yet",
      detail: !unsaved
        ? "Saving is taking too long. Your writing is safe in Faden, but if you close now, what’s on your computer may be out of date."
        : files.length
          ? "Saving is taking too long. If you close Faden now, you may lose your latest changes, and files on your computer may be out of date."
          : "Saving is taking too long. If you close Faden now, you may lose your latest changes.",
      buttons: ["Keep Faden open", "Close anyway"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    closedAnyway = response === 1;
    return closedAnyway;
  });
  // If it was closing to quit, or closing anyway, that is called off too: a
  // later close of the window is only that.
  handle("window:stay", () => {
    quitting = false;
    closedAnyway = false;
  });
  handle("window:close", () => {
    canClose = true;
    win.close();
  });
  const saved = new HistoryFiles(dataDir);
  await saved.reclaim();
  handle("workspace:read", () => saved.read());
  // Saves the old way (the move to records couldn't be made): from then on,
  // the page writes no automatic backup, which a start without records would
  // take for newer than workspace.json, and one under way is removed again.
  // A page loaded again tries the move again.
  let savedAsBefore = 0;
  handle("workspace:commit", (commit) => {
    savedAsBefore++;
    pageSavedAsBefore = true;
    return saved.commit(commit);
  });
  const backups = new BackupFiles(dataDir);
  handle("backup:write", async (json) => {
    if (pageSavedAsBefore) return "saved the old way";
    const before = savedAsBefore;
    await backups.write(json, () => savedAsBefore === before);
  });
  handle("backups:newerThanSaved", () =>
    backups.newerThan(path.join(dataDir, "workspace.json")),
  );
  const copies = new RestoreCopyFiles(dataDir);
  handle("restoreCopies:keep", (copy) => copies.keep(copy));
  handle("restoreCopies:markKept", (id) => copies.markKept(id));
  handle("restoreCopies:discard", (id) => copies.discard(id));
  handle("restoreCopies:prune", () => copies.prune());
  handle("restoreCopies:list", () => copies.list());
  handle("restoreCopies:read", (id) => copies.read(id));
  handle("files:pick", async () => {
    const result = await dialog.showOpenDialog(win, {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Writing", extensions: ["md", "markdown", "txt"] }],
    });
    return result.canceled
      ? []
      : Promise.all(result.filePaths.map((p) => broker.grant(p)));
  });
  handle("files:folder", async () => {
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
    });
    return result.canceled ? [] : broker.chooseDirectory(result.filePaths[0]);
  });
  handle("files:save", ({ handle, content, hash }) =>
    broker.save(handle, content, hash),
  );
  handle("files:saveAs", async ({ name, content }) => {
    if (typeof content !== "string" || Buffer.byteLength(content) > 2_000_000)
      throw new Error("Invalid document.");
    const result = await dialog.showSaveDialog(win, {
      defaultPath: path.basename(String(name || "Untitled.md")),
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await atomicWrite(result.filePath, content);
    return broker.grant(result.filePath);
  });
  registerExport(handle, () => win);
  function createWindow() {
    // The window and the page start in the mode the writer uses, before the
    // page has read its settings.
    const dark = saved.startsDark(nativeTheme.shouldUseDarkColors);
    win = new BrowserWindow({
      // Shown once the page has painted: its first paint has the writer's
      // light or dark mode (public/first-paint.js), which the window's own
      // colour may not.
      show: false,
      width: 1440,
      height: 960,
      minWidth: 800,
      minHeight: 600,
      title: "Faden",
      icon: path.join(here, "../assets/icon.png"),
      backgroundColor: dark ? "#191816" : "#ebe9e4",
      webPreferences: {
        preload: path.join(here, "preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        additionalArguments: [
          ...(dark ? ["--faden-dark"] : []),
          // Feature flags (src/flags.ts), for this start only.
          ...(process.env.FADEN_FLAGS
            ? [`--faden-flags=${process.env.FADEN_FLAGS}`]
            : []),
        ],
      },
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(origin + "/")) {
        event.preventDefault();
        try {
          if (["http:", "https:"].includes(new URL(url).protocol))
            shell.openExternal(url);
        } catch {}
      }
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        if (["http:", "https:"].includes(new URL(url).protocol))
          shell.openExternal(url);
      } catch {}
      return { action: "deny" };
    });
    // The View menu and F11 change it too; the page follows either way.
    const fullScreen = () =>
      win.webContents.send("window:fullScreen", win.isFullScreen());
    win.on("enter-full-screen", fullScreen);
    win.on("leave-full-screen", fullScreen);
    canClose = false;
    win.webContents.on("did-navigate", () => {
      pageSavedAsBefore = false;
    });
    win.on("close", (event) => {
      if (!canClose) {
        event.preventDefault();
        win.webContents.send("workspace:flush");
        return;
      }
    });
    // Something was written after the page agreed to close, so it stayed
    // open: it saves that and agrees again.
    win.webContents.on("will-prevent-unload", () => {
      if (!canClose) return;
      canClose = false;
      closedAnyway = false;
      win.webContents.send("workspace:flush");
    });
    const shown = win;
    const show = () => {
      if (!shown.isDestroyed() && !shown.isVisible()) shown.show();
    };
    win.once("ready-to-show", show);
    setTimeout(show, 3000);
    win.loadURL(origin);
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  app.on("window-all-closed", () => {
    // With a save stuck, a new window could not read or save anything.
    if (process.platform !== "darwin" || quitting || closedAnyway) app.quit();
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  // The app would wait for the stuck save before it ends, with no window
  // left, and couldn't be opened again.
  app.on("quit", () => {
    if (closedAnyway) process.kill(process.pid, "SIGKILL");
  });
}
boot().catch((error) => {
  console.error(error.message);
  app.quit();
});
