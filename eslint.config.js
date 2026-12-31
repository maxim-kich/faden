// `npm run lint`: where code may reach, and nothing else. No style rules.
// The rules are in scripts/lint-boundaries.js. A list entry is an exact path,
// a folder ending in "/**", or "**/*.ext".
//
// eslint-suppressions.json holds the exceptions that existed when the rules
// came in, counted per file and rule. It only shrinks. Adding an entry or
// raising a count needs the owner's word: the linter can't tell, because a
// regenerated file passes. A new violation fails, and so does an entry whose
// violation is gone (remove it with `npm run lint -- --prune-suppressions`).
import typescript from "@typescript-eslint/parser";
import { rules } from "./scripts/lint-boundaries.js";

// R1: no React, no screen, no platform.
const core = {
  files: [
    "src/core/**",
    "src/store/**",
    "src/sync/**",
    "src/keys/**",
    "src/storage/split.ts",
    "src/appearance.ts",
    "src/color.ts",
    "src/commentAnchors.ts",
    "src/conversations.ts",
    "src/documentLinks.ts",
    "src/focusSettings.ts",
    "src/goals.ts",
    "src/history.ts",
    "src/id.ts",
    "src/keybindings.ts",
    "src/markdownPolicy.ts",
    "src/projectReplace.ts",
    "src/readingText.ts",
    "src/replace.ts",
    "src/search.ts",
    "src/settingsPatch.ts",
    "src/sourceModel.ts",
    "src/treeOrder.ts",
    "src/types.ts",
    "src/validContent.ts",
    "src/versions.ts",
    "src/welcome.ts",
    "src/wordCount.ts",
  ],
};

// R2, R4: the only code that knows which platform it runs on.
const platform = {
  files: [
    "src/platform/**",
    "src/storage/**",
    "src/desktop.ts",
    "src/fullscreen.ts",
    "src/historyStorage.ts",
    "src/offline/offline.ts",
    "src/phoneBars.ts",
    "src/platform.ts",
    "src/visibleArea.ts",
  ],
  except: ["src/storage/split.ts"],
};

// R3: what is on screen, and its hooks.
const ui = {
  files: [
    "**/*.tsx",
    "src/ui/**",
    "src/commentTracking.ts",
    "src/useKeybindings.ts",
    "src/useLeaving.ts",
  ],
};

// R3: what screen code may not import.
const storage = {
  files: [
    "src/store/**",
    "src/storage/**",
    "src/historyStorage.ts",
    "src/platform/storage.ts",
  ],
};

// What only some files may import, by name.
const KEEPS_KEYS = [
  "src/keys/**",
  "src/platform/account/adding.ts",
  "src/platform/account/connection.ts",
  "src/platform/account/keys.ts",
];
const theKey = {
  regex: "(^|/)keys(/index)?$",
  importNames: ["accountKeyFrom"],
  message: "Take the key from platform/account/connection.ts.",
};
const inner = {
  regex: "(^|/)keys/inner(/|$)",
  message: "Only src/keys/index.ts is for the app.",
};
const asking = {
  regex: "(^|/)connection$",
  importNames: ["askThrough"],
  message: "Only platform/sync/requests.ts sends, and it locks first.",
};
/** An import() names nothing, so it isn't let through at all. */
const onlyOwn = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns }],
  "no-restricted-syntax": [
    "error",
    {
      selector:
        "ImportExpression[source.value=/(^|\\u002F)(keys(\\u002F|$)|connection$)/]",
      message: "Import it by name, so that it is checked.",
    },
  ],
});

export default [
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    languageOptions: { parser: typescript },
  },
  {
    files: ["desktop/**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
  {
    files: [
      "src/**/*.ts",
      "src/**/*.tsx",
      "desktop/**/*.js",
      "desktop/**/*.mjs",
      "desktop/**/*.cjs",
    ],
    // Exceptions go in eslint-suppressions.json, where they are counted.
    linterOptions: { noInlineConfig: true },
    plugins: { faden: { rules } },
    settings: {
      boundaries: {
        core,
        platform,
        ui,
        storage,
        coreBannedPackages: [
          "react",
          "react/**",
          "react-dom",
          "react-dom/**",
          "@tiptap/**",
          "@codemirror/**",
          "lucide-react",
          "idb-keyval",
        ],
        // Also when read off `window`, `globalThis` or `self`.
        coreBannedGlobals: [
          "window",
          "document",
          "navigator",
          "location",
          "localStorage",
          "sessionStorage",
          "indexedDB",
          "IDBKeyRange",
          "matchMedia",
          "requestAnimationFrame",
          "alert",
          "confirm",
          "fetch",
        ],
        // Also when read off `window`, `globalThis` or `self`.
        platformGlobals: [
          "indexedDB",
          "IDBKeyRange",
          "localStorage",
          "fadenDesktop",
        ],
        platformMembers: ["navigator.storage", "navigator.serviceWorker"],
      },
    },
    rules: {
      "faden/core-is-pure": "error",
      "faden/one-place-for-platform": "error",
      "faden/ui-not-storage": "error",
      "faden/platform-not-ui": "error",
      "faden/desktop-apart": "error",
    },
  },
  {
    // The key that opens everything, as it is stored: what locks or opens the
    // writing gets it from a connection, which knows whose it is. And what goes
    // to the server is locked where it is sent.
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: [...KEEPS_KEYS, "src/platform/sync/requests.ts"],
    rules: onlyOwn(theKey, inner, asking),
  },
  {
    files: ["src/platform/sync/requests.ts"],
    rules: onlyOwn(theKey, inner),
  },
];
