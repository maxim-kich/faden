// What the rest of the app asks about the platform it runs on.
// Storage first: loading ./storage.ts creates the storage.
export * from "./storage";
export * from "./download";
import { desktop, type DesktopBridge } from "../desktop";
export { desktop };
/** The part of the desktop bridge that writes files: what export and
 *  replace across the project need. */
export type FileSaver = Pick<
  DesktopBridge,
  "saveFile" | "exportFile" | "exportPdf"
>;
// src/platform.ts, the file beside this folder.
export { mac } from "../platform";
/** Whether this is the desktop app. */
export const isDesktop = !!desktop;
