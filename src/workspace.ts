import { validateConversations } from "./conversations";
import { sourceOnlyReason } from "./markdownPolicy";
import type { Workspace, WritingDoc } from "./types";
import { uid } from "./id";
import { sanitizeOrder } from "./treeOrder";
import { migrateComment, validComment } from "./commentAnchors";
import {
  limitHistory,
  migrateRevisions,
  validKeepDays,
  validRevisions,
} from "./history";
import { mark } from "./store/saved";
export { workspaceSave } from "./store/saved";
import { isNewerFormat } from "./historyStorage";
import {
  defaultAppearance,
  sanitizeAppearance,
  sanitizeFontSize,
} from "./appearance";
import { sanitizeGoals } from "./goals";
import { sanitizeFocusSettings } from "./focusSettings";
import { sanitizeKeybindings } from "./keybindings";
import { WELCOME_TITLE, welcomeMarkdown } from "./welcome";
export { uid };
export function makeDoc(
  title = "Untitled",
  folder = "",
  markdown = "",
): WritingDoc {
  // A new file descends from this tab's first read of it (store/saved.ts).
  return mark(
    {
      id: uid(),
      title,
      folder,
      markdown,
      ...(markdown ? { originalMarkdown: markdown } : {}),
      sourceOnlyReason: sourceOnlyReason(markdown),
      updated: new Date().toISOString(),
      comments: [],
      proposals: [],
      translations: {},
      chat: [],
    },
    0,
  );
}
/** A workspace that has never existed before: only the welcome document. */
export function initialWorkspace(desktopApp: boolean): Workspace {
  const doc = makeDoc(WELCOME_TITLE, "", welcomeMarkdown(desktopApp));
  return {
    version: 1,
    id: uid(),
    conversations: [],
    docs: [doc],
    folders: [],
    sources: [],
    settings: {
      context: "",
      style: "",
      instructions: "",
      language: "",
      openToLibrary: false,
      fontSize: 20,
      appearance: defaultAppearance(),
    },
    activeId: doc.id,
    chat: [],
  };
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown, keys: string[]): boolean {
  return record(value) && keys.every((key) => typeof value[key] === "string");
}
function safeWebURL(value: unknown): boolean {
  try {
    return (
      typeof value === "string" &&
      ["http:", "https:"].includes(new URL(value).protocol)
    );
  } catch {
    return false;
  }
}
function validStoredSource(value: unknown): boolean {
  return (
    record(value) &&
    strings(value, ["id", "title", "url", "notes", "content"]) &&
    safeWebURL(value.url) &&
    (value.captured === undefined || typeof value.captured === "string") &&
    Array.isArray(value.links) &&
    value.links.every((l) => strings(l, ["docId", "blockId", "quote"]))
  );
}
function validActionUndo(value: unknown): boolean {
  if (!record(value)) return false;
  switch (value.kind) {
    case "setting":
      return (
        ["context", "style", "instructions", "language"].includes(
          String(value.key),
        ) && strings(value, ["before", "after"])
      );
    case "source":
      return (
        typeof value.id === "string" &&
        validStoredSource(value.after) &&
        record(value.after) &&
        value.after.id === value.id &&
        (value.before === null ||
          (validStoredSource(value.before) &&
            record(value.before) &&
            value.before.id === value.id))
      );
    case "comment_reply":
      return (
        strings(value, ["docId", "commentId"]) &&
        [value.before, value.after].every(
          (replies) =>
            Array.isArray(replies) &&
            replies.every((reply) => strings(reply, ["author", "text"])),
        )
      );
    case "create_document":
      return strings(value, ["docId", "title", "folder"]);
    default:
      return false;
  }
}
function validAction(a: unknown): boolean {
  if (
    !record(a) ||
    ![
      "setting",
      "create_document",
      "research",
      "format",
      "save_source",
      "link_source",
      "source_note",
      "reply_comment",
    ].includes(String(a.type))
  )
    return false;
  if (
    [
      "key",
      "value",
      "title",
      "query",
      "format",
      "blockId",
      "evidenceId",
      "sourceId",
      "commentId",
      "before",
    ].some((key) => a[key] !== undefined && typeof a[key] !== "string")
  )
    return false;
  if (
    ["applied", "dismissed", "reverted"].some(
      (key) => a[key] !== undefined && typeof a[key] !== "boolean",
    )
  )
    return false;
  if (a.undo !== undefined && !validActionUndo(a.undo)) return false;
  switch (a.type) {
    case "setting":
      return (
        ["context", "style", "instructions", "language"].includes(
          String(a.key),
        ) && typeof a.value === "string"
      );
    case "create_document":
      return typeof a.title === "string";
    case "research":
      return typeof a.query === "string";
    case "format":
      return (
        typeof a.blockId === "string" &&
        ["bold", "italic", "heading"].includes(String(a.format))
      );
    case "save_source":
      return typeof a.evidenceId === "string";
    case "link_source":
      return typeof a.sourceId === "string" && typeof a.blockId === "string";
    case "source_note":
      return typeof a.sourceId === "string" && typeof a.value === "string";
    case "reply_comment":
      return typeof a.commentId === "string" && typeof a.value === "string";
    default:
      return false;
  }
}
function validChat(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (m) =>
        strings(m, ["content"]) &&
        (m.conversationId === undefined ||
          typeof m.conversationId === "string") &&
        ["user", "assistant"].includes(m.role) &&
        (!m.actions ||
          (Array.isArray(m.actions) && m.actions.every(validAction))) &&
        (!m.evidence ||
          (Array.isArray(m.evidence) &&
            m.evidence.every(
              (e: unknown) =>
                record(e) &&
                strings(e, ["id", "title", "url"]) &&
                safeWebURL(e.url) &&
                ["snippet", "page"].includes(String(e.kind)) &&
                ["description", "content", "captured"].every(
                  (key) => e[key] === undefined || typeof e[key] === "string",
                ),
            ))) &&
        (!m.activity ||
          (Array.isArray(m.activity) &&
            m.activity.every(
              (r: unknown) =>
                record(r) &&
                strings(r, ["name", "input", "status", "detail"]) &&
                ["search", "read_source"].includes(String(r.name)) &&
                ["running", "complete", "error"].includes(String(r.status)),
            ))),
    )
  );
}

const nodeTypes = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "blockquote",
  "hardBreak",
  "horizontalRule",
  "codeBlock",
  "image",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);
/** 400 quotes or 200 levels of a list. Firefox can't draw 675 or 275. */
const DEEPEST = 400;
function validContent(value: unknown, depth = 0): boolean {
  if (!record(value) || depth > DEEPEST || !nodeTypes.has(String(value.type)))
    return false;
  if (value.text !== undefined && typeof value.text !== "string") return false;
  if (value.attrs !== undefined && !record(value.attrs)) return false;
  if (
    value.marks !== undefined &&
    (!Array.isArray(value.marks) ||
      !value.marks.every(
        (m) =>
          record(m) &&
          [
            "bold",
            "italic",
            "strike",
            "code",
            "link",
            "underline",
            "comment",
          ].includes(String(m.type)),
      ))
  )
    return false;
  return (
    value.content === undefined ||
    (Array.isArray(value.content) &&
      value.content.every((n) => validContent(n, depth + 1)))
  );
}
export function validateWorkspace(value: unknown): Workspace {
  const w = value as Workspace;
  // A later version may save a new format. This one leaves it alone and says
  // why, rather than calling the writing damaged.
  if (isNewerFormat(w))
    throw new Error(
      "This writing was saved by a newer version of Faden. Update Faden (in a browser, reload the page) and try again. Nothing has been changed.",
    );
  const fail = () => {
    throw new Error(
      "This backup contains invalid or unsupported workspace data. Your current workspace has not been replaced.",
    );
  };
  if (
    !record(w) ||
    (w.chatDrafts !== undefined &&
      (!record(w.chatDrafts) ||
        !Object.values(w.chatDrafts).every((v) => typeof v === "string"))) ||
    (w.chatAttachments !== undefined &&
      (!record(w.chatAttachments) ||
        !Object.values(w.chatAttachments).every(
          (v) => Array.isArray(v) && v.every((id) => typeof id === "string"),
        ))) ||
    (w.id !== undefined && typeof w.id !== "string") ||
    (w.conversations !== undefined &&
      !validateConversations(w.conversations)) ||
    w.version !== 1 ||
    !Array.isArray(w.docs) ||
    !w.docs.length ||
    !Array.isArray(w.sources) ||
    !Array.isArray(w.folders) ||
    !validChat(w.chat) ||
    !strings(w.settings, ["context", "style", "instructions", "language"]) ||
    typeof w.settings.openToLibrary !== "boolean" ||
    sanitizeFontSize(w.settings.fontSize) === null
  )
    return fail();
  // Appearance is forgiving: a damaged theme falls back to defaults rather
  // than blocking a restore of the writing.
  w.settings = {
    ...w.settings,
    appearance: sanitizeAppearance(w.settings.appearance),
    // Older workspaces have none; the defaults apply without adding it.
    ...(w.settings.writingFocus === undefined
      ? {}
      : { writingFocus: sanitizeFocusSettings(w.settings.writingFocus) }),
  };
  // Shortcuts are forgiving too: unknown or damaged ones use the defaults.
  const keybindings = sanitizeKeybindings(w.settings.keybindings);
  if (keybindings) w.settings.keybindings = keybindings;
  else delete w.settings.keybindings;
  // An unknown period keeps versions the usual 30 days.
  if (validKeepDays(w.settings.keepVersionsDays) === null)
    delete w.settings.keepVersionsDays;
  // Goals are forgiving too: damaged ones are dropped, not the writing.
  const goals = sanitizeGoals(w.goals);
  if (goals) w.goals = goals;
  else delete w.goals;
  // Scroll switches too: anything but folder paths is dropped.
  if (w.scrollFolders !== undefined) {
    const scrolls = Array.isArray(w.scrollFolders)
      ? w.scrollFolders.filter((f) => typeof f === "string" && f)
      : [];
    if (scrolls.length) w.scrollFolders = scrolls;
    else delete w.scrollFolders;
  }
  const validFolder = (f: unknown) =>
    typeof f === "string" &&
    (f === "" ||
      (!f.startsWith("/") &&
        f.split("/").every((p) => p && p !== "." && p !== "..")));
  if (
    !w.folders.every(validFolder) ||
    new Set(w.docs.map((d) => d?.id)).size !== w.docs.length
  )
    return fail();
  for (const d of w.docs) {
    if (
      !strings(d, ["id", "title", "markdown", "folder", "updated"]) ||
      !d.id ||
      !validFolder(d.folder) ||
      !Number.isFinite(Date.parse(d.updated)) ||
      (d.fileHandle !== undefined && typeof d.fileHandle !== "string") ||
      (d.fileHash !== undefined && typeof d.fileHash !== "string") ||
      (d.historyRef !== undefined && typeof d.historyRef !== "string") ||
      [d.originalMarkdown, d.sourceOnlyReason].some(
        (v) => v !== undefined && typeof v !== "string",
      ) ||
      (d.allowRemoteImages !== undefined &&
        typeof d.allowRemoteImages !== "boolean") ||
      (d.revisions !== undefined && !validRevisions(d.revisions)) ||
      (d.sourceAnchors !== undefined &&
        (!Array.isArray(d.sourceAnchors) ||
          !d.sourceAnchors.every(
            (b) =>
              strings(b, ["id", "text", "type"]) &&
              Number.isSafeInteger(b.pos) &&
              b.pos >= 0 &&
              Number.isSafeInteger(b.size) &&
              b.size >= 0 &&
              (b.level === undefined || [1, 2, 3, 4, 5, 6].includes(b.level)),
          ))) ||
      !validChat(d.chat) ||
      !Array.isArray(d.comments) ||
      !Array.isArray(d.proposals) ||
      !record(d.translations) ||
      (d.content && (!validContent(d.content) || d.content.type !== "doc"))
    )
      return fail();
    if (
      !d.comments.every(validComment) ||
      new Set(d.comments.map((c) => c.id)).size !== d.comments.length
    )
      return fail();
    d.comments = d.comments.map(migrateComment);
    if (
      !d.proposals.every(
        (p) =>
          strings(p, ["id", "blockId", "before", "after", "reason", "batch"]) &&
          ["pending", "accepted", "rejected", "reverted"].includes(p.status) &&
          (p.target === undefined ||
            (p.target === "translation" &&
              strings(p, ["language", "source"]))) &&
          (p.sourceSnapshot === undefined ||
            (strings(p.sourceSnapshot, ["before", "after"]) &&
              Array.isArray(p.sourceSnapshot.anchors) &&
              p.sourceSnapshot.anchors.every(
                (b) =>
                  strings(b, ["id", "text", "type"]) &&
                  Number.isSafeInteger(b.pos) &&
                  b.pos >= 0 &&
                  Number.isSafeInteger(b.size) &&
                  b.size >= 0,
              ))) &&
          (p.conversationId === undefined ||
            typeof p.conversationId === "string") &&
          (p.sourceMode === undefined || typeof p.sourceMode === "boolean") &&
          (p.previousSource === undefined ||
            typeof p.previousSource === "string") &&
          [p.beforeNode, p.afterNode].every(
            (node) =>
              node === undefined ||
              (validContent(node) &&
                ["paragraph", "heading", "codeBlock"].includes(
                  String(node.type),
                ) &&
                node.attrs?.id === p.blockId),
          ),
      )
    )
      return fail();
    if (
      !Object.values(d.translations).every(
        (language) =>
          record(language) &&
          Object.values(language).every((s) => strings(s, ["text", "source"])),
      )
    )
      return fail();
  }
  for (const source of w.sources) {
    if (
      !strings(source, ["id", "title", "url", "notes", "content"]) ||
      (source.conversationIds !== undefined &&
        (!Array.isArray(source.conversationIds) ||
          !source.conversationIds.every((id) => typeof id === "string"))) ||
      !Array.isArray(source.links) ||
      !source.links.every((l) => strings(l, ["docId", "blockId", "quote"]))
    )
      return fail();
    try {
      if (!["http:", "https:"].includes(new URL(source.url).protocol))
        return fail();
    } catch {
      return fail();
    }
  }
  for (const d of w.docs)
    if (d.revisions) d.revisions = migrateRevisions(d.revisions);
  // Like appearance, a damaged order falls back to A–Z, never fails.
  const order = sanitizeOrder(w.order);
  if (order) w.order = order;
  else delete w.order;
  if (!w.id) w.id = uid();
  if (!w.conversations) w.conversations = [];
  w.conversations = w.conversations.map((c) =>
    c.status === "running"
      ? {
          ...c,
          status: "cancelled",
          summary: "Interrupted when the app closed. Reopen to continue.",
        }
      : c,
  );
  if (!w.docs.some((d) => d.id === w.activeId)) w.activeId = w.docs[0].id;
  return w;
}
/** One file from the trash, checked as the files of a backup are, so nothing
 *  damaged gets into the writing. */
export function checkTrashed(doc: WritingDoc): WritingDoc {
  try {
    return validateWorkspace({ ...initialWorkspace(false), docs: [doc] })
      .docs[0];
  } catch {
    throw new Error(
      `“${doc.title}” can’t be brought back: its copy in the trash is damaged.`,
    );
  }
}
/**
 * A backup to restore, ready to save, and what it will lack:
 * - `missingHistory`: files whose versions the backup doesn't hold. A
 *   recovery copy names history it couldn't read (`historyRef`,
 *   `unreadableHistory`), which this install can't look up.
 * - `trimmedHistory`: files whose oldest automatic versions are left out
 *   to fit the per-document size cap.
 * The writer is asked before restoring either way.
 */
export function readBackup(value: unknown): {
  workspace: Workspace;
  missingHistory: string[];
  trimmedHistory: string[];
} {
  const w = validateWorkspace(value) as Workspace & {
    unreadableHistory?: unknown;
  };
  const missingHistory: string[] = [];
  for (const d of w.docs) {
    if (d.historyRef !== undefined && d.revisions === undefined)
      missingHistory.push(d.title);
    delete d.historyRef;
  }
  delete w.unreadableHistory;
  const workspace = limitHistory(w);
  const trimmedHistory = workspace.docs
    .filter((d, i) => d.revisions !== w.docs[i].revisions)
    .map((d) => d.title);
  return { workspace, missingHistory, trimmedHistory };
}
