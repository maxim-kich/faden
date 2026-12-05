// What the rest of the app asks about the platform it runs on.
// Storage first: loading ./storage.ts creates the storage.
export * from "./storage";
export * from "./download";
import { desktop } from "../desktop";
export { desktop };
// src/platform.ts, the file beside this folder.
export { mac } from "../platform";
/** Whether this is the desktop app. */
export const isDesktop = !!desktop;
