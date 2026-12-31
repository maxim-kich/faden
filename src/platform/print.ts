// Printing a page of its own, apart from what is on the screen.

/** The browser's print dialog, where "Save as PDF" is one choice. The page is
 *  gone a minute later, or once `until` is over. */
export async function printInBrowser(
  html: string,
  title: string,
  until?: AbortSignal,
) {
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
  until?.addEventListener("abort", () => frame.remove());
  try {
    await loaded;
    const view = frame.contentWindow!;
    await Promise.all(
      [...view.document.images].map((img) => img.decode().catch(() => {})),
    );
    if (until?.aborted) return;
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
