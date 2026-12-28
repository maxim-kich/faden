import { marked, type Token, type Tokens } from "marked";

type Fingerprint = string | number | boolean | null | Fingerprint[];

class UnsupportedMarkdown extends Error {}

function unsupported(reason: string): never {
  throw new UnsupportedMarkdown(reason);
}

function children(token: Token): Token[] {
  if (!("tokens" in token) || !Array.isArray(token.tokens))
    unsupported("Unrecognized Markdown content needs the source editor.");
  return token.tokens;
}

// These extensions are otherwise silently interpreted as ordinary text by
// CommonMark/GFM. Treat ambiguous input conservatively rather than stripping
// extension syntax during an editor round trip. Code is deliberately exempt.
function extensionReason(raw: string): string | undefined {
  if (/\[\^[^\]\n]+\]/.test(raw))
    return "Footnotes need the Markdown source editor.";
  if (/!?\[[^\]\n]+\]\s*\[[^\]\n]*\]/.test(raw))
    return "Reference links need the Markdown source editor.";
  // Pandoc-style math: `$$`, or `$x$` where neither inner edge is a space
  // and the closing dollar is not followed by a digit. Prices such as "$20"
  // or "$5 and $10" stay ordinary prose.
  if (/\$\$|\$[^\s$](?:[^$\n]*[^\s$\\])?\$(?!\d)|\\[([]/.test(raw))
    return "Math needs the Markdown source editor.";
  if (
    /(?:^|\n)\s*(?::::|!!!|\?\?\?|\+\+\+)(?:\s|$)/.test(raw) ||
    /\{\{|\}\}|\[\[|\]\]|\{%|%\}|\{[#.:][^}\n]*\}|==[^=\n]+==|\^[^\s^]+\^/.test(
      raw,
    )
  )
    return "Extended Markdown syntax needs the Markdown source editor.";
  return undefined;
}

/** `&`, `<`, `>` and `"` one way, however they are written: `Tom & Jerry` and
 *  `Tom &amp; Jerry` read the same. Any other entity (`&copy;`) stays apart
 *  from its letters. */
const plainSigns = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Whether an escaped `[` opens words in brackets, as the visual editor writes
 *  "[sic]", and not math: up to the escaped `]` only words, numbers and a
 *  sentence's punctuation, a hyphen only inside a word. */
function bracketedWords(after: Token[]): boolean {
  const raw = after.map((token) => token.raw).join("");
  const words = raw.slice(0, Math.max(0, raw.indexOf("\\]")));
  return (
    /\p{L}{2}/u.test(words) &&
    /^(?:[\p{L}\p{M}\p{N}\s.,;:!?'"‘’“”…–—]|(?<=\p{L})-(?=\p{L}))+$/u.test(
      words,
    )
  );
}

function inline(tokens: Token[]): Fingerprint[] {
  const result: Fingerprint[] = [];
  for (const [index, token] of tokens.entries()) {
    let value: Fingerprint;
    switch (token.type) {
      case "text":
      case "escape": {
        if (
          token.type === "escape" &&
          /^\\[([]$/.test(token.raw) &&
          !(
            token.raw === "\\[" &&
            (tokens[index + 1]?.raw.startsWith("^") ||
              bracketedWords(tokens.slice(index + 1)))
          )
        )
          unsupported("Math delimiters need the Markdown source editor.");
        if (token.type === "text") {
          const reason = extensionReason(token.raw);
          if (reason) unsupported(reason);
        }
        // Only soft whitespace collapses. Explicit hard breaks and all code
        // whitespace have their own tokens and remain significant.
        value = plainSigns(String(token.text)).replace(/[\t\n\r ]+/g, " ");
        break;
      }
      case "strong":
      case "em":
      case "del":
        value = [token.type, inline(children(token))];
        break;
      case "codespan":
        value = ["codespan", token.text];
        break;
      case "br":
        value = ["br"];
        break;
      case "link":
      case "image": {
        // Reference destinations can be resolved by marked, but their source
        // definitions must not disappear during conversion to inline links.
        if (
          !("autolink" in token && token.autolink) &&
          !/^!?\[[\s\S]*\]\(/.test(token.raw) &&
          !(token.type === "link" && !token.raw.startsWith("["))
        )
          unsupported("Reference links need the Markdown source editor.");
        value = [
          token.type,
          token.href,
          token.title ?? null,
          inline(children(token)),
        ];
        break;
      }
      case "html":
        unsupported("HTML needs the Markdown source editor.");
      default:
        unsupported(
          `Unsupported Markdown (${token.type}) needs the source editor.`,
        );
    }
    // Escaped text and ordinary text may be split differently by the lexer.
    if (typeof value === "string" && typeof result.at(-1) === "string")
      result[result.length - 1] = `${result.at(-1)}${value}`.replace(
        /[\t\n\r ]+/g,
        " ",
      );
    else result.push(value);
  }
  return result;
}

function blockInline(tokens: Token[]): Fingerprint[] {
  const result = inline(tokens);
  // Outer paragraph whitespace does not render; keep spacing inside marks,
  // link labels, inline code and images intact.
  if (typeof result[0] === "string") result[0] = result[0].trimStart();
  const last = result.length - 1;
  if (typeof result[last] === "string") result[last] = result[last].trimEnd();
  return result.filter((part) => part !== "");
}

function blockTokens(tokens: Token[]): Fingerprint[] {
  const result: Fingerprint[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "space":
        break;
      case "paragraph":
      case "text": {
        result.push(["paragraph", blockInline(children(token))]);
        break;
      }
      case "heading":
        result.push(["heading", token.depth, blockInline(children(token))]);
        break;
      case "hr":
        result.push(["hr"]);
        break;
      case "blockquote":
        result.push(["blockquote", blockTokens(children(token))]);
        break;
      case "code":
        result.push(["code", token.lang ?? "", token.text]);
        break;
      case "list": {
        const list = token as Tokens.List;
        result.push([
          "list",
          list.ordered,
          list.ordered ? list.start : null,
          list.items.map((item) => {
            if (item.task)
              unsupported("Task lists need the Markdown source editor.");
            return blockTokens(item.tokens);
          }),
        ]);
        break;
      }
      case "table": {
        const table = token as Tokens.Table;
        const cell = (value: Tokens.TableCell): Fingerprint =>
          blockInline(value.tokens);
        result.push([
          "table",
          table.align,
          table.header.map(cell),
          table.rows.map((row) => row.map(cell)),
        ]);
        break;
      }
      case "def":
        unsupported("Link definitions need the Markdown source editor.");
      case "html":
        unsupported("HTML needs the Markdown source editor.");
      default:
        unsupported(
          `Unsupported Markdown (${token.type}) needs the source editor.`,
        );
    }
  }
  return result;
}

function fingerprint(markdown: string): Fingerprint[] {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (
    /^(?:\uFEFF)?(?:---|\+\+\+)\n[\s\S]*?\n(?:---|\+\+\+)(?:\n|$)/.test(
      normalized,
    )
  )
    unsupported("Document metadata needs the Markdown source editor.");
  // Detect math delimiters that marked tokenizes as backslash escapes.
  // A block-level check would incorrectly reject literal code examples.
  const tokens = marked.lexer(normalized, { gfm: true });
  const result = blockTokens(tokens);
  // A rich editor may keep a trailing empty paragraph as a caret destination
  // after a table or image. Markdown represents it only as final blank lines.
  while (result.length && JSON.stringify(result.at(-1)) === '["paragraph",[]]')
    result.pop();
  return result;
}

/** Explain why rich editing cannot safely represent this Markdown. */
export function sourceOnlyReason(markdown: string): string | undefined {
  try {
    fingerprint(markdown);
    return undefined;
  } catch (error) {
    return error instanceof UnsupportedMarkdown
      ? error.message
      : "This Markdown could not be checked safely. Use the source editor.";
  }
}

/** Compare meaning and structure, never accepting an unrecognized round trip. */
export function markdownEquivalent(before: string, after: string): boolean {
  if (before === after) return true;
  const withoutFinalLines = (value: string) =>
    value.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (withoutFinalLines(before) === withoutFinalLines(after)) return true;
  try {
    return (
      JSON.stringify(fingerprint(before)) === JSON.stringify(fingerprint(after))
    );
  } catch {
    return false;
  }
}
