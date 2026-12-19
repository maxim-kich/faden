import type { WritingConversation } from "./conversations";
import type { JSONContent } from "@tiptap/core";
import type { AppearanceSettings } from "./appearance";
import type { WritingGoals } from "./goals";
import type { FocusSettings } from "./focusSettings";
import type { KeybindingOverrides } from "./keybindings";
export type Block = {
  id: string;
  text: string;
  pos: number;
  size: number;
  type: string;
  level?: number;
  editableFrom?: number;
  editableTo?: number;
};
/** Where a comment's passage was last seen, in the document's plain text
 *  (blocks joined by line breaks); see commentAnchors.ts. */
export type CommentAnchor = {
  /** The passage as it reads now. */
  text: string;
  /** Up to 40 characters before and after it. */
  prefix: string;
  suffix: string;
  offset: number;
};
/** A reply in a comment's thread. `id` and `created` are missing in
 *  replies stored before threads were shown. */
export type CommentReply = {
  id?: string;
  author: string;
  text: string;
  created?: string;
};
/** A note on a passage. Stored with the workspace, never in the Markdown. */
export type Comment = {
  id: string;
  /** The passage as it read when the comment was made. */
  quote: string;
  text: string;
  author: "You" | "AI";
  resolved: boolean;
  /** The thread: replies under the first note, oldest first. */
  replies: CommentReply[];
  created: string;
  updated: string;
  anchor: CommentAnchor;
  /** The passage was deleted; the comment keeps its quote. */
  orphaned?: boolean;
};
export type Proposal = {
  conversationId?: string;
  id: string;
  blockId: string;
  before: string;
  after: string;
  reason: string;
  status: "pending" | "accepted" | "rejected" | "reverted";
  sourceMode?: boolean;
  sourceSnapshot?: { before: string; after: string; anchors: Block[] };
  target?: "translation";
  language?: string;
  source?: string;
  previousSource?: string;
  beforeNode?: JSONContent;
  afterNode?: JSONContent;
  batch: string;
};
export type Segment = { text: string; source: string };
export type Message = {
  conversationId?: string;
  role: "user" | "assistant";
  content: string;
  actions?: Action[];
  evidence?: ResearchEvidence[];
  activity?: ToolActivity[];
};
export type ActionUndo =
  | {
      kind: "setting";
      key: "context" | "style" | "instructions" | "language";
      before: string;
      after: string;
    }
  | { kind: "source"; id: string; before: Source | null; after: Source }
  | {
      kind: "comment_reply";
      docId: string;
      commentId: string;
      before: Comment["replies"];
      after: Comment["replies"];
    }
  | { kind: "create_document"; docId: string; title: string; folder: string };
export type Action = {
  type:
    | "setting"
    | "create_document"
    | "research"
    | "format"
    | "save_source"
    | "link_source"
    | "source_note"
    | "reply_comment";
  key?: string;
  value?: string;
  title?: string;
  query?: string;
  format?: "bold" | "italic" | "heading";
  blockId?: string;
  evidenceId?: string;
  sourceId?: string;
  commentId?: string;
  before?: string;
  undo?: ActionUndo;
  reverted?: boolean;
  applied?: boolean;
  dismissed?: boolean;
};
export type Source = {
  conversationIds?: string[];
  id: string;
  title: string;
  url: string;
  notes: string;
  content: string;
  captured?: string;
  links: { docId: string; blockId: string; quote: string }[];
};
export type Revision = {
  /** Missing in workspaces saved before named versions; added on load. */
  id: string;
  markdown: string;
  at: string;
  /** Named versions are kept forever and stand out in the history panel. */
  name?: string;
  description?: string;
  /** When the snapshot was taken; retention counts from here. Defaults to `at`. */
  captured?: string;
};
export type WritingDoc = {
  id: string;
  title: string;
  folder: string;
  markdown: string;
  content?: JSONContent;
  originalMarkdown?: string;
  /** Earlier versions, oldest first. Retention lives in history.ts. */
  revisions?: Revision[];
  /** Only in the saved workspace: the record holding `revisions` (historyStorage.ts). */
  historyRef?: string;
  sourceOnlyReason?: string;
  sourceAnchors?: Block[];
  allowRemoteImages?: boolean;
  updated: string;
  fileHandle?: string;
  fileHash?: string;
  comments: Comment[];
  proposals: Proposal[];
  translations: Record<string, Record<string, Segment>>;
  chat: Message[];
};
export type Settings = {
  context: string;
  style: string;
  instructions: string;
  language: string;
  openToLibrary: boolean;
  /** Writing text size in pixels, 16–28. */
  fontSize: number;
  /** Missing in workspaces from before the Settings page. */
  appearance?: AppearanceSettings;
  /** Focus mode's choices; missing in older workspaces. */
  writingFocus?: FocusSettings;
  /** Shortcuts the writer changed; missing ones use the defaults. */
  keybindings?: KeybindingOverrides;
  /** No longer read: Scrolls are switched on per folder
   *  (platform/scrollFolders.ts). Kept so the value an older version saved
   *  goes back to it unchanged. */
  scrolls?: boolean;
  /** Days automatic versions are kept (history.ts); missing means 30. */
  keepVersionsDays?: number;
};
export type Workspace = {
  id?: string;
  conversations?: WritingConversation[];
  chatDrafts?: Record<string, string>;
  chatAttachments?: Record<string, string[]>;
  version: 1;
  docs: WritingDoc[];
  folders: string[];
  /** The writer's order of the file tree; see treeOrder.ts. */
  order?: Record<string, string[]>;
  /** Folders switched on as Scrolls, by path (core/scrollMarks.ts); missing
   *  means none. Saved in the workspace record's `extra`, which versions
   *  that don't know it keep (store/convert.ts). */
  scrollFolders?: string[];
  sources: Source[];
  settings: Settings;
  activeId: string;
  chat: Message[];
  /** Word goals and words written per day; see goals.ts. */
  goals?: WritingGoals;
};

export type ResearchEvidence = {
  id: string;
  title: string;
  url: string;
  kind: "snippet" | "page";
  description?: string;
  content?: string;
  captured?: string;
};
export type ToolActivity = {
  name: "search" | "read_source";
  input: string;
  status: "running" | "complete" | "error";
  detail: string;
};
export type ConnectionStatus = {
  available?: boolean;
  account?: { email?: string; plan?: string };
  login?: { loginId: string; verificationUrl: string; userCode: string };
  error?: string;
  configured: boolean;
  model: string | null;
  baseUrl?: string;
  storage?: "session" | "saved" | "environment" | "none";
  search: string;
};
