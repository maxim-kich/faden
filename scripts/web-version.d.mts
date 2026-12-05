// Types for web-version.mjs, which vite.config.ts and the tests read.
type Remote = { remote?: string };
type Pinned = { remote?: string; commit?: string };
export const BASE_FILE: string;
export function parseBase(text: string): [number, number];
export function webVersion(cwd?: string, commit?: string): string;
export function hideCredentials(text: string): string;
export function headCommit(cwd?: string): string;
export function buildInfo(cwd?: string): { version: string; commit: string };
export function pageInfo(html: string): {
  version: string | null;
  commit: string | null;
};
export function checkBuild(html: string, cwd?: string, commit?: string): string;
export function compareVersions(a: string, b: string): number;
export function releaseCheck(cwd?: string, options?: Pinned): void;
export function tagRelease(
  version: string,
  cwd?: string,
  options?: Pinned,
): "tagged" | "already";
export function tagLive(html: string, cwd?: string, options?: Remote): string;
