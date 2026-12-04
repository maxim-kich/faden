// Runs an export and hands the result over: a download in the browser, a
// save dialog in the desktop app. Each format's code is loaded only here,
// when the writer actually exports.
import type { DesktopBridge } from "../desktop";
import type { WritingDoc } from "../types";
import {
  buildManuscript,
  compileMarkdown,
  exportFileName,
  FORMATS,
  imageKind,
  type ExportFormat,
  type ExportOptions,
  type ExportScope,
  type TreeLayout,
} from "./manuscript";

export type ExportRequest = {
  format: ExportFormat;
  scope: ExportScope;
  options: ExportOptions;
  docs: WritingDoc[];
  layout: TreeLayout;
};
/** What happened, for the dialog to say: saved where, or sent to print. */
export type ExportResult = {
  kind: "saved" | "downloaded" | "printed" | "cancelled";
  path?: string;
};

function downloadBytes(name: string, data: Uint8Array | string, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The browser's print dialog, where "Save as PDF" is one choice. */
async function printInBrowser(html: string, title: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText =
    "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  const loaded = new Promise((resolve) =>
    frame.addEventListener("load", resolve, { once: true }),
  );
  frame.srcdoc = html;
  document.body.append(frame);
  try {
    await loaded;
    const view = frame.contentWindow!;
    await Promise.all(
      [...view.document.images].map((img) => img.decode().catch(() => {})),
    );
    // Browsers name the PDF after the page that prints.
    const before = document.title;
    document.title = title;
    // Prints this frame without the focus, which the writer may have moved
    // since the export began.
    view.print();
    document.title = before;
  } finally {
    // Some browsers return from print() before the dialog closes.
    setTimeout(() => frame.remove(), 60_000);
  }
}

const language = () =>
  (typeof navigator !== "undefined" && navigator.language) || "en";

export async function runExport(
  request: ExportRequest,
  desktop: DesktopBridge | undefined,
): Promise<ExportResult> {
  const { format, docs } = request;
  const manuscript = buildManuscript(
    docs,
    request.layout,
    request.scope,
    request.options,
    language(),
  );
  if (!manuscript.chapters.length)
    throw new Error("There are no files to export here.");
  const name = exportFileName(manuscript.title, format);
  let data: Uint8Array | string;
  if (format === "md") data = compileMarkdown(manuscript);
  else if (format === "docx")
    data = await (await import("./docx")).buildDocx(manuscript, docs);
  else if (format === "epub")
    data = await (await import("./epub")).buildEpub(manuscript, docs);
  else {
    const { htmlDocument } = await import("./html");
    const html = htmlDocument({
      manuscript,
      docs,
      chapterHref: (i) => `#${manuscript.chapters[i].anchor}`,
      // The HTML file keeps every address as written; nothing is fetched
      // until it is opened. Printing shows what the other formats embed.
      image: (src) =>
        format === "html" ||
        imageKind(src) === "embedded" ||
        (imageKind(src) === "web" && request.options.remoteImages)
          ? src
          : null,
    });
    if (format === "pdf") {
      if (desktop) {
        const path = await desktop.exportPdf(name, html);
        return path ? { kind: "saved", path } : { kind: "cancelled" };
      }
      await printInBrowser(html, manuscript.title);
      return { kind: "printed" };
    }
    data = html;
  }
  if (desktop) {
    const path = await desktop.exportFile(name, data);
    return path ? { kind: "saved", path } : { kind: "cancelled" };
  }
  downloadBytes(name, data, FORMATS[format].mime);
  return { kind: "downloaded" };
}
