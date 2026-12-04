import type { Message, Block } from "./types";

export type WritingConversation = {
  id: string;
  parentId: string;
  kind: "comment" | "research";
  title: string;
  docId?: string;
  commentId?: string;
  anchor?: { blockId: string; quote: string; paragraph: string };
  contextBlocks?: Block[];
  brief: string;
  parentSummary: string;
  messages: Message[];
  status: "idle" | "running" | "complete" | "cancelled" | "error";
  summary: string;
  sourceIds: string[];
  draft: string;
  created: string;
  updated: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function strings(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return record(value) && keys.every((key) => typeof value[key] === "string");
}
function optionalStrings(value: Record<string, unknown>, keys: string[]) {
  return keys.every(
    (key) => value[key] === undefined || typeof value[key] === "string",
  );
}
function webURL(value: unknown) {
  try {
    return (
      typeof value === "string" &&
      ["http:", "https:"].includes(new URL(value).protocol)
    );
  } catch {
    return false;
  }
}
function validSource(value: unknown): boolean {
  return (
    strings(value, ["id", "title", "url", "notes", "content"]) &&
    webURL(value.url) &&
    optionalStrings(value, ["captured"]) &&
    Array.isArray(value.links) &&
    value.links.every((link) => strings(link, ["docId", "blockId", "quote"]))
  );
}
function validUndo(value: unknown): boolean {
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
        validSource(value.after) &&
        record(value.after) &&
        value.after.id === value.id &&
        (value.before === null ||
          (validSource(value.before) &&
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
function validAction(value: unknown): boolean {
  if (
    !record(value) ||
    !optionalStrings(value, [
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
    ]) ||
    !["applied", "dismissed", "reverted"].every(
      (key) => value[key] === undefined || typeof value[key] === "boolean",
    ) ||
    (value.undo !== undefined && !validUndo(value.undo))
  )
    return false;
  switch (value.type) {
    case "setting":
      return (
        ["context", "style", "instructions", "language"].includes(
          String(value.key),
        ) && typeof value.value === "string"
      );
    case "create_document":
      return typeof value.title === "string";
    case "research":
      return typeof value.query === "string";
    case "format":
      return (
        typeof value.blockId === "string" &&
        ["bold", "italic", "heading"].includes(String(value.format))
      );
    case "save_source":
      return typeof value.evidenceId === "string";
    case "link_source":
      return strings(value, ["sourceId", "blockId"]);
    case "source_note":
      return strings(value, ["sourceId", "value"]);
    case "reply_comment":
      return strings(value, ["commentId", "value"]);
    default:
      return false;
  }
}
function validMessages(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (message) =>
        strings(message, ["content"]) &&
        ["user", "assistant"].includes(String(message.role)) &&
        optionalStrings(message, ["conversationId"]) &&
        (message.actions === undefined ||
          (Array.isArray(message.actions) &&
            message.actions.every(validAction))) &&
        (message.evidence === undefined ||
          (Array.isArray(message.evidence) &&
            message.evidence.every(
              (evidence) =>
                strings(evidence, ["id", "title", "url"]) &&
                webURL(evidence.url) &&
                ["snippet", "page"].includes(String(evidence.kind)) &&
                optionalStrings(evidence, [
                  "description",
                  "content",
                  "captured",
                ]),
            ))) &&
        (message.activity === undefined ||
          (Array.isArray(message.activity) &&
            message.activity.every(
              (activity) =>
                strings(activity, ["name", "input", "status", "detail"]) &&
                ["search", "read_source"].includes(String(activity.name)) &&
                ["running", "complete", "error"].includes(
                  String(activity.status),
                ),
            ))),
    )
  );
}

/** Validate imported records before replacing any of the current workspace. */
export function validateConversations(
  value: unknown,
): value is WritingConversation[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every((conversation) => {
    if (
      !strings(conversation, [
        "id",
        "parentId",
        "kind",
        "title",
        "brief",
        "parentSummary",
        "status",
        "summary",
        "draft",
        "created",
        "updated",
      ]) ||
      !conversation.id ||
      ids.has(String(conversation.id)) ||
      !/^(document|workspace):.+$/.test(String(conversation.parentId)) ||
      !["comment", "research"].includes(String(conversation.kind)) ||
      !["idle", "running", "complete", "cancelled", "error"].includes(
        String(conversation.status),
      ) ||
      !optionalStrings(conversation, ["docId", "commentId"]) ||
      (conversation.docId !== undefined && !conversation.docId) ||
      (conversation.commentId !== undefined && !conversation.commentId) ||
      (String(conversation.parentId).startsWith("document:") &&
        conversation.parentId !== `document:${conversation.docId}`) ||
      !Number.isFinite(Date.parse(String(conversation.created))) ||
      !Number.isFinite(Date.parse(String(conversation.updated))) ||
      !validMessages(conversation.messages) ||
      !Array.isArray(conversation.sourceIds) ||
      !conversation.sourceIds.every(
        (id) => typeof id === "string" && id.length > 0,
      ) ||
      (conversation.contextBlocks !== undefined &&
        (!Array.isArray(conversation.contextBlocks) ||
          !conversation.contextBlocks.every(
            (b) =>
              strings(b, ["id", "text", "type"]) &&
              typeof b.pos === "number" &&
              Number.isSafeInteger(b.pos) &&
              b.pos >= 0 &&
              typeof b.size === "number" &&
              Number.isSafeInteger(b.size) &&
              b.size >= 0 &&
              ["editableFrom", "editableTo", "level"].every(
                (k) =>
                  b[k] === undefined ||
                  (typeof b[k] === "number" && Number.isFinite(b[k])),
              ),
          ))) ||
      (conversation.anchor !== undefined &&
        (!strings(conversation.anchor, ["blockId", "quote", "paragraph"]) ||
          !conversation.anchor.blockId))
    )
      return false;
    if (
      conversation.kind === "comment" &&
      (!conversation.commentId ||
        !conversation.docId ||
        !conversation.anchor ||
        conversation.id !== `comment:${conversation.commentId}`)
    )
      return false;
    ids.add(String(conversation.id));
    return true;
  });
}
