// Exports: save a finished file where the writer chooses, and print HTML to
// PDF with Chromium's own printing instead of shipping a PDF library.
import { app, BrowserWindow, dialog } from "electron";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../server/storage.js";

const LIMIT = 200_000_000;
const FILTERS = {
  docx: "Word document",
  pdf: "PDF",
  epub: "EPUB e-book",
  html: "Web page",
  md: "Markdown",
};

function filtersFor(name) {
  const extension = path.extname(name).slice(1).toLowerCase();
  if (!FILTERS[extension]) throw new Error("Unsupported export type.");
  return [{ name: FILTERS[extension], extensions: [extension] }];
}

async function chooseFile(win, name) {
  const defaultPath = path.basename(String(name || "Untitled"));
  const result = await dialog.showSaveDialog(win, {
    defaultPath,
    filters: filtersFor(defaultPath),
  });
  return result.canceled || !result.filePath ? null : result.filePath;
}

/** US and Canadian locales print on Letter paper, everyone else on A4. */
const paper = () =>
  /[-_](US|CA|MX|PH)$/i.test(app.getLocale()) ? "Letter" : "A4";

export async function printToPdf(html) {
  // A window of its own that runs no scripts and has no access to Faden.
  const printer = new BrowserWindow({
    show: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const temp = path.join(
    app.getPath("temp"),
    `faden-export-${randomUUID()}.html`,
  );
  try {
    await writeFile(temp, html, { mode: 0o600 });
    printer.webContents.on("will-navigate", (event) => event.preventDefault());
    await printer.loadFile(temp);
    return await printer.webContents.printToPDF({
      pageSize: paper(),
      printBackground: false,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });
  } finally {
    printer.destroy();
    await rm(temp, { force: true });
  }
}

export function registerExport(handle, getWindow) {
  handle("export:save", async ({ name, data }) => {
    const bytes =
      typeof data === "string"
        ? data
        : data instanceof Uint8Array
          ? Buffer.from(data)
          : null;
    if (bytes === null || bytes.length > LIMIT)
      throw new Error("Invalid export.");
    const file = await chooseFile(getWindow(), name);
    if (!file) return null;
    await atomicWrite(file, bytes, 0o644);
    return file;
  });
  handle("export:pdf", async ({ name, html }) => {
    if (typeof html !== "string" || html.length > LIMIT)
      throw new Error("Invalid export.");
    const file = await chooseFile(getWindow(), name);
    if (!file) return null;
    await atomicWrite(file, await printToPdf(html), 0o644);
    return file;
  });
}
