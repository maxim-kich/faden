// Whether this is what the visual editor stores of a text: nodes and marks
// it knows, each in its form.
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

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
export function validContent(value: unknown, depth = 0): boolean {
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
