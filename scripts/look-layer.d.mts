// Types for look-layer.mjs, which vite.config.ts reads.
type Container = { nodes: unknown[] };
export function lookLayer(): {
  postcssPlugin: string;
  OnceExit(root: Container, helpers: { AtRule: unknown }): void;
};
