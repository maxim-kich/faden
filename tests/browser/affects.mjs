// Which browser spec files a change to each file can affect, for
// `npm run check:quick -- --affected` (scripts/affected-specs.mjs).
//
// One line per pattern: [pattern, specs] or [pattern, specs, { desktop: true }].
// specs is a list of spec names (tests/browser/<name>.spec.ts), ALL, NONE, or
// a function of the pattern's match that returns names, or DESKTOP_ONLY for a
// line that only sets the desktop flag. Every line a file matches counts,
// and their specs add up; no line takes a spec away. A file that matches no
// line but DESKTOP_ONLY ones runs every spec, so a new file needs a line
// here. `desktop: true` reminds the writer of the change to run the desktop
// tests.
//
// When unsure, choose more specs or ALL, never fewer. A narrow line names the
// spec files that use what the file shows: say how they were found. A
// component that every page renders can have a narrow line, since its crash
// fails those specs too; CSS that every page loads can't, so it is ALL.
export const ALL = "ALL";
export const NONE = "NONE";
export const DESKTOP_ONLY = "DESKTOP_ONLY";

const specs = (names) => names.split(" ");

// Spec files whose text mentions the feature: the words searched for are
// above each list, a word starting small in either case.
// "Export"
const EXPORT = specs(
  "cloudflare comments export history offline replace settings tree-order ui-components writer",
);
// "goal", "Statistics"
const GOALS = specs("goals two-tabs");
// "comment"
const COMMENTS = specs(
  "cloudflare comments history history-cleanup offline phone-bars replace storage tree-order two-tabs writer",
);
// "version history", "History"
const HISTORY = specs(
  "comments history history-cleanup motion offline replace settings storage ui-components writing-focus",
);
// "in all files"
const REPLACE_ALL = specs("comments offline replace tree-order ui-components");
// "quick open", "search", "Go to file"
const SEARCH = specs(
  "comments keybindings lazy-parts motion offline replace tree-order ui-components writer writing-focus writing-surface",
);
// "heading", "Sections", "section rail"
const HEADINGS = specs(
  "comments goals history settings ui-components writing-surface",
);
// "tree", "drag", "Move", "reorder"
const TREE = specs(
  "comments export lazy-parts motion tree-order ui-components welcome writer writing-surface",
);
// "settings"
const SETTINGS = specs(
  "cloudflare comments history history-cleanup keybindings offline replace settings storage tree-order two-tabs ui-components welcome writer writing-focus",
);
// "Text style"
const TEXT_STYLE = specs("phone-bars replace ui-components writing-surface");
// "update", "Reload"
const UPDATE = specs(
  "cloudflare comments history history-cleanup offline replace retry-save settings storage tree-order two-tabs writer writing-surface",
);
// "focus mode", "typewriter", "fullscreen"
const FOCUS = specs(
  "comments history keybindings offline phone-bars ui-components writer writing-focus writing-surface",
);
// "Storage and backup"
const STORAGE = specs("history-cleanup offline settings storage two-tabs");
// "Appearance", "theme"
const APPEARANCE = specs(
  "history-cleanup motion offline settings storage two-tabs ui-components welcome writer writing-focus",
);
// "shortcut"
const SHORTCUTS = specs(
  "comments history keybindings replace settings storage ui-components writing-focus",
);
// "dictation"
const DICTATION = specs(
  "dictation dictation-engine dictation-markdown dictation-scrolls dictation-settings",
);
// The spec files that build the app and serve it themselves.
const BUILT = specs("cloudflare offline welcome");
// The smallest spec file: enough to run the browser part of the check.
const ONE = specs("lazy-parts");
// What every writer does: type, save, reload, leave. A module that App.tsx
// or start-up code calls on ordinary renders or saves needs at least these.
const CORE = specs("retry-save typing-pause writer");

const desktop = { desktop: true };

export default [
  // Repository files that no page uses.
  [
    /^\.env\.example$|^\.gitignore$|^\.prettierignore$|^components\.json$/,
    NONE,
  ],
  [/^\.githooks\/|^\.github\//, NONE],
  // The linter's settings and its old exceptions: only `npm run lint` reads
  // them.
  [/^eslint\.config\.js$|^eslint-suppressions\.json$/, NONE],
  [
    /^(README|AGENTS|CLAUDE|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT|TRADEMARK|PRIVACY)\.md$|^docs\//,
    NONE,
  ],
  [/^\.nvmrc$/, NONE],
  // Served as /licenses.txt, which Settings → About shows.
  [/^LICENSE$|^THIRD_PARTY_NOTICES\.md$/, ["settings"], desktop],
  [/^assets\//, NONE, desktop],
  [/^brand\//, NONE],
  // What stands beside dictation's files; no page reads it.
  [/^speech\//, NONE],
  [/^cloudflare\/.+\.md$/, NONE],
  [/^cloudflare\/worker\.js$|^wrangler\.jsonc$/, ["cloudflare"]],
  // The local server's stand-in waitlist uses these too.
  [
    /^cloudflare\/(waitlist|email|confirm-page)\.js$/,
    ["cloudflare", "offline", "welcome"],
  ],
  // Dictation's files: the preview has no bucket, so it only says so.
  [/^cloudflare\/speech\.js$/, ["cloudflare"]],
  // Applied by hand to the databases; no page reads them.
  [/^cloudflare\/migrations(-accounts)?\/.+\.sql$/, NONE],
  // Accounts and sync: no page uses them yet. The local server has them too.
  [/^cloudflare\/(account|sync)\/.+\.js$/, ["cloudflare"]],
  [/^server\/account\.js$|^scripts\/(invite|restore-accounts)\.mjs$/, NONE],
  [/^desktop\//, NONE, desktop],
  [
    /^index\.html$|^package(-lock)?\.json$|^tsconfig\.json$|^vite\.config\.ts$/,
    ALL,
  ],
  [/^package\.json$/, NONE, desktop],
  // The desktop tests drive most of the app (saving, closing, export,
  // history, folder order, full screen, find, welcome, comments), so any
  // change to what the app is built from asks for them.
  [
    /^src\/|^public\/|^pwa\/|^index\.html$|^package-lock\.json$|^vite\.config\.ts$/,
    DESKTOP_ONLY,
    desktop,
  ],
  [/^playwright\.(web\.)?config\.ts$/, ALL],
  [/^playwright\.desktop\.config\.ts$/, NONE, desktop],
  [/^public\/_headers$/, ["cloudflare", "offline"]],
  [/^public\/first-paint\.js$/, ALL],
  [/^public\/(favicon\.svg|manifest\.webmanifest|icons\/)/, BUILT],
  // The waitlist email's and confirm page's pictures.
  [/^public\/email\//, ["cloudflare"]],
  [/^pwa\/service-worker\.js$/, BUILT],
  [/^pwa\/vite-plugin\.ts$/, ALL],

  // The check's own scripts have unit tests; one small spec runs the
  // browser part of the check with them.
  [
    /^scripts\/(budget|ci-gate|deploy|deploy-order|deploy-outcome|deploy-run|dry-run|first-steps|icon|speech-files|stored-formats)\.mjs$/,
    NONE,
  ],
  // The deploy check and the staging build, which cloudflare.spec.ts runs
  // against Cloudflare's local preview (with what they import).
  [
    /^scripts\/(deploy-preflight|headers|release|secrets|staging|verify-deploy|wrangler)\.mjs$/,
    ["cloudflare"],
  ],
  [/^scripts\/(check-queue|check-supervisor|temp-dir)\.mjs$/, NONE],
  [/^scripts\/(affected-specs)\.mjs$/, NONE],
  [/^scripts\/lint-boundaries\.js$/, NONE],
  // A plugin of every build and of the development server.
  [/^scripts\/licenses\.(mjs|d\.mts)$/, ALL],
  [/^scripts\/write-licenses\.mjs$/, NONE],
  [
    /^scripts\/(check|check-reporter|mac-remote|mac-share|run-check|spec-files|test-accounting)\.mjs$/,
    ONE,
  ],
  [/^scripts\/web-version\.(mjs|d\.mts)$|^web-version\.txt$/, ALL],
  // Read by playwright.config.ts, so by every browser test.
  [/^scripts\/old-names\.mjs$/, ALL],

  [/^server\/index\.js$/, ["offline", "welcome"]],
  // The local server's database and bucket for them, and tests of the Worker's
  // code.
  [/^server\/(d1|r2)\.js$/, NONE],
  [/^server\/storage\.js$/, ["offline", "welcome"], desktop],

  [/^src\/App\.tsx$/, ALL],
  [
    /^src\/(Comments|CommentsUI)\.tsx$|^src\/(comments|commentHighlight)\.css$/,
    COMMENTS,
  ],
  [
    /^src\/(commentAnchors|commentMark|commentTracking|conversations)\.ts$/,
    ALL,
  ],
  // Names, paths and file edits: the file tree on every render; new,
  // renamed, moved, deleted, forked and imported files and folders, and the
  // links and versions a rename or move rewrites. The extra specs make, fork
  // or import files.
  [
    /^src\/core\/(files|names)\.ts$/,
    [
      ...TREE,
      ...CORE,
      "history",
      "phone-bars",
      "replace",
      "settings",
      "writing-focus",
    ],
  ],
  // The folder words ("folder" or "Scroll") and icons: in the file tree,
  // the sidebar and the dialogs on every page that shows the files.
  [/^src\/(core|ui)\/folderWords\.tsx?$/, ALL],
  // Reading imported files, and the hash a desktop file is compared by.
  // Every spec that imports Markdown files through the file or folder
  // picker; the desktop app imports files and compares their hash.
  [
    /^src\/core\/importing\.ts$/,
    [
      "comments",
      "export",
      "phone-bars",
      "replace",
      "ui-components",
      "welcome",
      "writer",
      "writing-focus",
      "writing-surface",
    ],
    desktop,
  ],
  [/^src\/components\/FdnWordmark\.tsx$/, ALL],
  [/^src\/components\/ui\//, ALL],
  [
    /^src\/(appearance|applyAppearance|color|confirmGuard|desktop|documentLinks)\.ts$/,
    ALL,
  ],
  [/^src\/(Editor|find|FindBar|Panel|SourceEditor)\.tsx$/, ALL],
  // Read by the visual editor at Enter, Backspace and Delete.
  [/^src\/ui\/visibleCaret\.ts$/, ALL],
  [/^src\/ExportDialog\.tsx$|^src\/export\//, EXPORT],
  [
    /^src\/(flagged|flags|focusSettings|goals|history|historyStorage|id|keybindings)\.ts$/,
    ALL,
  ],
  [/^src\/goals\.css$/, ALL],
  [/^src\/fullscreen\.ts$/, [...FOCUS, ...CORE]],
  [/^src\/HistoryPanel\.tsx$|^src\/versions\.ts$/, [...HISTORY, ...CORE]],
  [/^src\/(lazyPart|onDemand)\.tsx$|^src\/lib\//, ALL],
  [/^src\/(main\.tsx|markdownPolicy\.ts)$/, ALL],
  // Every text written on the usual page goes through it.
  [/^src\/core\/lineStarts\.ts$/, ALL],
  [/^src\/offline\/offline\.ts$/, ALL],
  [/^src\/offline\/offline\.css$/, ALL],
  [/^src\/offline\/OfflineUi\.tsx$/, [...UPDATE, ...CORE]],
  [/^src\/offline\/OfflineUi\.tsx$/, SETTINGS],
  [/^src\/(phoneBars|platform)\.ts$|^src\/phoneBars\.css$/, ALL],
  [/^src\/PhoneTextStyle\.tsx$/, [...TEXT_STYLE, ...CORE, "writing-focus"]],
  [
    /^src\/ProjectReplaceDialog\.tsx$|^src\/(projectReplace|readingText)\.ts$|^src\/projectReplace\.css$/,
    REPLACE_ALL,
  ],
  [
    /^src\/(replace|sourceFocus|sourceModel)\.ts$|^src\/richExtensions\.tsx$/,
    ALL,
  ],
  [
    /^src\/(SearchList|SearchResults)\.tsx$|^src\/search\.ts$/,
    [...SEARCH, ...CORE],
  ],
  [/^src\/SectionNav\.tsx$/, [...HEADINGS, ...CORE, "scrolls"]],
  // The AI provider and Settings → AI's storage on this device.
  [
    /^src\/core\/(ai|aiAddress|openAiCompatible|openRouter)\.ts$|^src\/platform\/ai(Secrets)?\.ts$/,
    ["ai-settings", "settings", "proofread"],
  ],
  // Proofreading: the request, the rules for running proofreads and their
  // suggestions, how places follow edits, and the screen that shows them.
  // The app loads all of it on first use only.
  [
    /^src\/core\/(proofread|proofreadJobs|proofreadKeep|proofreadWords|readingPlaces|textChanges)\.ts$|^src\/ui\/(proofreadScreen\.tsx|proofread\.css)$/,
    ["proofread"],
  ],
  // Where proofreads are kept across a reload, loaded with proofreading.
  [/^src\/platform\/proofreadStore\.ts$/, ["proofread"]],
  // Which files open in their Markdown source: every spec that switches.
  [/^src\/platform\/sourceViews\.ts$/, ALL],
  // The review of a proofread's suggestions: its card at the text's edge
  // is placed with the phone's formatting bar and beside comment cards.
  [
    /^src\/ui\/(proofreadReview\.tsx|proofreadMarks\.ts|proofreadSourceMarks\.ts|proofreadScreen\.tsx|proofread\.css)$/,
    ["proofread", "comments", "phone-bars"],
  ],
  // Making a proofread's edits in the visual editor, which keeps the
  // comments' marks in place.
  [/^src\/ui\/proofreadPlaces\.ts$/, ["proofread", "comments"]],
  // The proofread button beside a selection: it loads with the first
  // selection, as comments and Find select text.
  [
    /^src\/ui\/ProofreadSelection\.tsx$/,
    ["proofread", "comments", "phone-bars", "replace", ...CORE],
  ],
  // The formatting bar's proofread button, the file panel's mark and what
  // loads the rest: in the formatting bar and in every file row.
  [/^src\/ui\/(ProofreadButtons\.tsx|proofreadHub\.ts)$/, ALL],
  // Settings → AI's switch, which shows or hides those buttons.
  [/^src\/platform\/aiSwitch\.ts$/, ALL],
  // Settings → Dictation's switch, read as the app starts.
  [/^src\/platform\/dictationSwitch\.ts$/, [...DICTATION, ...ONE]],
  // Dictation, loaded only with its flag and switch on and a voice to listen
  // with: what listens, its choices on this device, the rules for the words
  // and all it shows.
  [
    /^src\/core\/(dictationState|markdownPlace|openWords|spokenText)\.ts$|^src\/platform\/(demoVoice|dictationSettings)\.ts$|^src\/ui\/(LanguageOffer\.tsx|languageWords\.ts|dictationScreen\.tsx|dictation\.css|dictation(Key|Mark|Place|Rich|Source|Text)?\.ts)$/,
    DICTATION,
  ],
  // What listens for real: the other dictation specs have a voice of their
  // own, but look for one without it too.
  [/^src\/core\/heardWords\.ts$|^src\/platform\/speech\//, DICTATION],
  // Asked for a voice as the app starts, by flagged.ts.
  [/^src\/platform\/voice\.ts$/, [...DICTATION, ...ONE]],
  // Settings → About's licenses, and their copy for offline use.
  [/^src\/platform\/licenses(\.ts|-module\.d\.ts)$/, ["settings", "offline"]],
  // Storage, downloads and what the app asks about the platform.
  [/^src\/platform\/(download|index|storage)\.ts$/, ALL],
  // Leaving the page (the warning, the last save) and closing the desktop
  // app's window, whose agreement to leave saves unfinished the warning
  // honours.
  [
    /^src\/platform\/(closing|leaving)\.ts$/,
    [...CORE, "offline", "two-tabs"],
    desktop,
  ],
  // Taking over what another tab saved, and where the caret goes then:
  // checked on coming back to any page, after every save.
  [
    /^src\/platform\/otherTabs\.ts$|^src\/core\/movedOffset\.ts$/,
    [...CORE, "history", "offline", "settings", "sync-taking", "two-tabs"],
  ],
  // Which version a press of Update moves to.
  [/^src\/platform\/newestUpdate\.ts$/, BUILT],
  [/^src\/settings\//, SETTINGS],
  // Settings → AI, its storage on this device, and the AI provider: only
  // Settings → AI uses them so far.
  [/^src\/settings\/AiSettings\.tsx$/, ["ai-settings"]],
  // Moving the providers there, and dictation's languages.
  [/^src\/settings\/reorder\.tsx$/, ["ai-settings", "dictation-settings"]],
  [/^src\/settings\/AppearanceSettings\.tsx$/, APPEARANCE],
  [/^src\/settings\/FocusSettings\.tsx$/, FOCUS],
  [
    /^src\/settings\/(KeybindingsSettings|KeybindingRow)\.tsx$/,
    [...SHORTCUTS, "dictation-settings"],
  ],
  // Settings → Dictation, and its key's row in Settings → Keybindings.
  [
    /^src\/settings\/(AddLanguage|DictationSettings|VoiceKeyRow|SettingsSelect)\.tsx$/,
    ["dictation-settings", "dictation-engine"],
  ],
  [/^src\/settings\/StorageSettings\.tsx$/, STORAGE],
  // The trash: its rules, its database and its window. Space used
  // counts it.
  [
    /^src\/(core|platform)\/trash\.ts$|^src\/core\/(bringBack|trashTrace)\.ts$|^src\/ui\/TrashWindow\.tsx$/,
    ["trash", "storage", "sync-driver", "sync-taking"],
  ],
  [/^src\/ui\/calmRed\.ts$/, ["trash", "account-delete", "account-devices"]],
  // Its row in the file panel, on every page.
  [/^src\/ui\/DeletedElsewhere\.tsx$/, ["two-tabs", "sync-taking"]],
  [/^src\/ui\/TrashRow\.tsx$/, ALL],
  [/^src\/settingsPatch\.ts$/, [...SETTINGS, ...APPEARANCE]],
  [/^src\/storage\//, ALL],
  [/^src\/store\//, ALL],
  // Sync's rules: the app only sends yet.
  [/^src\/(sync\/|core\/followedLinks\.ts$)/, ["sync-driver", "sync-taking"]],
  // A restore looks for sync's notes with it, whatever the flags.
  [
    /^src\/platform\/syncHere\.ts$/,
    [
      "account-sign-in",
      "settings",
      "sync-driver",
      "sync-notes-full",
      "sync-taking",
    ],
  ],
  // What a device keeps of an account: each browser has a database of its own.
  [
    /^src\/(core|platform)\/(account|sync)\/|^src\/platform\/ownDatabase\.ts$|^tests\/(account-(app|(adding|keys|kept|list|requests)\.test)|sync-(connection|notes)\.test)\.js$/,
    [
      "account-store",
      "account-requests",
      "account-sign-in",
      "account-recovery-key",
      "sync-notes",
      "sync-notes-full",
      "account-devices",
      "account-adding",
      "account-new-key",
      "account-use-key",
      "account-delete",
      "account-sync",
      "account-keyboard",
      "sync-driver",
      "sync-taking",
    ],
  ],
  // The keys: each browser has its own cryptography. What a device keeps
  // of an account uses them.
  [
    /^src\/keys\/|^tests\/keys-((pairing-)?cases\.js|examples\.(json|py))$/,
    ["keys", "account-requests"],
  ],
  [/^src\/(style|theme)\.css$/, ALL],
  [/^src\/treeOrder\.ts$/, ALL],
  [/^src\/treeReorder\.tsx$/, [...TREE, ...CORE]],
  // Icon buttons, file tree names and menus: on every page.
  [/^src\/ui\/Tool\.tsx$/, ALL],
  // Spec files that mention "recovery".
  [
    /^src\/ui\/RecoveryScreen\.tsx$/,
    ["history", "offline", "panel-strips", "settings", "storage", ...CORE],
  ],
  // Spec files that mention the banners' class names, buttons or an alert
  // on the page, or that restore a backup over open writing.
  [
    /^src\/ui\/Banners\.tsx$/,
    [
      "comments",
      "history",
      "history-cleanup",
      "offline",
      "replace",
      "settings",
      "storage",
      "tree-order",
      "two-tabs",
      "welcome",
      "writing-surface",
      ...CORE,
    ],
  ],
  // The file tree is on every page that shows the files: specs click its
  // rows by title, open the phone's file sheet, or just start the app.
  [/^src\/ui\/FileTree\.tsx$/, ALL],
  // The sidebar: on every page that shows the files, with Settings, the
  // statistics and the update button in it. Searching the spec files for
  // its names, buttons and those three found every spec but lazy-parts,
  // which renders it too.
  [/^src\/ui\/Sidebar\.tsx$/, ALL],
  // The account button and the file list's bottom row, on every page that
  // shows the files, with who joined the waitlist, read as they render.
  [
    /^src\/ui\/(AccountButton\.tsx|account\.css)$|^src\/(core|platform)\/waitlist\.ts$/,
    ALL,
  ],
  // "print"
  [
    /^src\/platform\/print\.ts$/,
    ["account-recovery-key", "cloudflare", "export"],
  ],
  // The account's button and screens, only where accounts are on.
  [
    /^src\/ui\/account\/|^src\/sync(Writing|Page|News)\.ts$/,
    [
      "account-sign-in",
      "account-recovery-key",
      "account-devices",
      "account-adding",
      "account-new-key",
      "account-use-key",
      "account-delete",
      "account-sync",
      "account-keyboard",
      "sync-driver",
      "sync-taking",
    ],
  ],
  [
    /^tests\/browser\/accounts\.ts$/,
    [
      "account-requests",
      "account-sign-in",
      "account-recovery-key",
      "account-devices",
      "account-adding",
      "account-new-key",
      "account-use-key",
      "account-delete",
      "account-sync",
      "account-keyboard",
      "sync-driver",
      "sync-taking",
    ],
  ],
  // The waitlist's dialog and form, loaded when the account button is pressed.
  // The account's screens share its window.
  [
    /^src\/ui\/(WaitlistDialog\.tsx|WindowPhoto\.tsx|fieldInView\.ts|waitlist\.css|waitlist-window-(light|dark)\.webp)$|^src\/(core|platform)\/waitlistForm\.ts$/,
    ["waitlist", "account-sign-in", "account-keyboard"],
  ],
  // The closed panels' strips and what moves the panels and the desk: the
  // spec that tests them and the ones that open those panels.
  [
    /^src\/ui\/(PanelStrips\.tsx|panelMotion\.ts|deskWheel\.ts|keyboardRings\.ts)$/,
    specs("history lazy-parts offline panel-strips tree-order writing-surface"),
  ],
  // Focus mode's way in and out: the specs that enter it.
  [
    /^src\/ui\/focus(Motion|Moves)\.ts$/,
    [...FOCUS, ...specs("panel-strips proofread")],
  ],
  // The look's surfaces, loaded on every page.
  [/^src\/ui\/(strips|controls|panels|dialogs|margin|phone)\.css$/, ALL],
  // Settings' look, loaded with Settings: the specs that open Settings.
  [
    /^src\/ui\/settings\.css$/,
    specs("ai-settings settings ui-components writing-surface"),
  ],
  // Version history's look, loaded with its panel.
  [/^src\/ui\/history\.css$/, [...HISTORY, "phone-bars", "writing-surface"]],
  // The comments' look at the text's edge, loaded with comments.
  [/^src\/ui\/commentsMargin\.css$/, specs("comments phone-bars proofread")],
  // Proofreading's look at the text's edge, loaded with proofreading.
  [/^src\/ui\/proofreadMargin\.css$/, specs("proofread comments phone-bars")],
  // Spec files that mention the formatting bar's class name or label, its
  // buttons ("Bold", "Numbered list", "Quote", "Undo", the link button),
  // the text style picker
  // ("Text style", "Normal text", "Heading"), or that rebind its keys. The
  // list button with its menu of list kinds is part of the bar.
  [
    /^src\/ui\/(FormatBar|ListButton)\.tsx$|^src\/ui\/useResting\.ts$/,
    [
      "cloudflare",
      "comments",
      "history",
      "keybindings",
      "lazy-parts",
      "motion",
      "offline",
      "phone-bars",
      "replace",
      "storage",
      "ui-components",
      "writing-focus",
      "writing-surface",
      ...CORE,
    ],
  ],
  // Spec files that mention "Link actions", put a Markdown link in the
  // writing, or press the link keys.
  [
    /^src\/ui\/LinkActions\.tsx$/,
    [
      "export",
      "keybindings",
      "phone-bars",
      "replace",
      "settings",
      "ui-components",
      "writing-surface",
      ...CORE,
    ],
  ],
  [
    /^src\/(types|typewriter|useKeybindings|useLeaving|visibleArea|welcome|wordCount)\.ts$/,
    ALL,
  ],
  [/^src\/useWritingFocus\.tsx$/, [...FOCUS, ...CORE]],
  [/^src\/(validContent|workspace)\.ts$/, ALL],
  [/^src\/WritingGoals\.tsx$/, [...GOALS, ...CORE]],
  // The panels the word count and statistics open, and their look, loaded
  // with them: the specs that open them.
  [
    /^src\/GoalsPanels\.tsx$|^src\/goalsPanels\.css$|^src\/ui\/stats\.css$/,
    [...GOALS, "phone-bars", "writing-surface"],
  ],
  // The newest workspace and the hook App.tsx holds it with: every change
  // to the writing passes through it and is counted for goals; opening and
  // switching files, export and replace read it. It saves the writing too:
  // the save queue, restore copies, two tabs, and closing the desktop app.
  [
    /^src\/core\/session\.ts$|^src\/ui\/useSession\.tsx$/,
    [
      ...GOALS,
      ...CORE,
      "export",
      "offline",
      "replace",
      "settings",
      "storage",
      "two-tabs",
    ],
    desktop,
  ],
  // Typing told to the app after a pause: every edit in either editor.
  [/^src\/core\/pause\.ts$|^src\/ui\/typingPause\.ts$/, ALL, desktop],
  [/^src\/writingFocus\.(css|ts)$/, ALL],
  // A Scroll: its rules, its editor and its look load only when one opens.
  // Its rail and the moving between its files
  // show only in a Scroll.
  [/^src\/ui\/scrollText\.ts$/, ["scrolls", "dictation", "dictation-scrolls"]],
  [
    /^src\/core\/scroll(Files)?\.ts$|^src\/ui\/(ScrollEditor\.tsx|ScrollRail\.tsx|scrollCaret\.ts|scrollNodes\.ts|scroll\.css)$/,
    ["scrolls", "dictation-scrolls"],
  ],
  [/^src\/ui\/forgetUndo\.ts$/, ["two-tabs"]],
  // A Scroll's Markdown view: its rules and its editor, loaded only when a
  // Scroll opens in it.
  [
    /^src\/core\/scrollSource\.ts$|^src\/ui\/(ScrollSource\.tsx|scrollPlace\.ts)$/,
    ["scrolls", "dictation-markdown"],
  ],
  // Which Scrolls open in their Markdown view, read whenever one opens and
  // when a folder moves.
  [/^src\/platform\/scrollSourceViews\.ts$/, ["scrolls", "ui-components"]],
  // Which folders are Scrolls, read by every file panel's folder rows, and
  // when a folder moves or is deleted; which Scroll is open, read as the
  // app starts; a file's content for the visual editor, read whenever one
  // opens.
  [
    /^src\/core\/scrollMarks\.ts$|^src\/ui\/editorContent\.ts$|^src\/platform\/openScroll\.ts$/,
    ALL,
  ],

  [/^tests\/[^/]+\.(test\.)?js$/, NONE],
  [/^tests\/browser\/affects\.mjs$/, NONE],
  [/^tests\/browser\/built\.ts$/, BUILT],
  [
    /^tests\/browser\/dictating\.ts$/,
    ["dictation", "dictation-markdown", "dictation-scrolls"],
  ],
  [
    /^tests\/browser\/novel\.ts$/,
    ["scrolls", "dictation-markdown", "dictation-scrolls"],
  ],
  [/^tests\/browser\/(helpers|test)\.ts$/, ALL],
  [/^tests\/browser\/(.+)\.spec\.ts$/, (match) => [match[1]]],
  [/^tests\/desktop\//, NONE, desktop],
];
