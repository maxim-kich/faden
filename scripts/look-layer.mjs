// Puts the look below a writer's custom CSS, as a PostCSS plugin that Vite
// runs on every stylesheet (vite.config.ts).
//
// The look's rules are written outside Tailwind's layers so they win over
// them, and many start with `:root`. Custom CSS is outside the layers too, so
// a plain `.dialog-panel { … }` lost to the more specific ones. Here they go
// into a layer of their own, "look": the last one, so among Faden's own
// styles everything wins and loses as before (src/theme.css sets the order),
// while anything outside the layers, as custom CSS is, wins over it.
//
// `!important` works the other way round: in a layer it would win over a
// writer's own `!important`. Those declarations stay outside.

/** Rules inside these apply as rules anywhere do; other at-rules
 *  (`@layer`, `@keyframes`, `@font-face`, `@property`…) stay as they are. */
const CONDITIONS = new Set(["media", "supports", "container"]);

/** Removes the declarations `drop` picks, and the rules that leaves empty. */
function prune(rule, drop) {
  rule.walkDecls((decl) => {
    if (drop(decl)) decl.remove();
  });
  const empty = (node) => {
    node.each((child) => {
      if (child.nodes) empty(child);
    });
    if (!node.nodes.some((child) => child.type !== "comment")) node.remove();
  };
  empty(rule);
}

function layerRules(container, AtRule) {
  let layer = null;
  // A copy of the list: the loop moves its nodes.
  for (const node of [...container.nodes]) {
    if (node.type === "comment") continue;
    if (node.type !== "rule") {
      layer = null;
      if (node.type === "atrule" && node.nodes && CONDITIONS.has(node.name))
        layerRules(node, AtRule);
      continue;
    }
    let important = false;
    node.walkDecls((decl) => {
      important ||= decl.important;
    });
    if (important) {
      const outside = node.clone();
      node.before(outside);
      prune(outside, (decl) => !decl.important);
      prune(node, (decl) => decl.important);
      // Nothing but !important: the copy is the whole rule.
      if (!node.parent) continue;
    }
    if (!layer) {
      layer = new AtRule({ name: "layer", params: "look", nodes: [] });
      layer.source = node.source;
      node.before(layer);
    }
    layer.append(node);
  }
}

export function lookLayer() {
  return {
    postcssPlugin: "look-layer",
    OnceExit(root, { AtRule }) {
      layerRules(root, AtRule);
    },
  };
}
