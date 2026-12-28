let last = { markdown: "", words: 0 };
/** Count prose words in Markdown, ignoring syntax, link destinations and HTML. */
export function countWords(markdown: string): number {
  // The app counts the open document on every render: remember the last
  // long one, so counting a short selection in between doesn't forget it.
  if (markdown.length < 5000) return count(markdown);
  if (markdown === last.markdown) return last.words;
  last = { markdown, words: count(markdown) };
  return last.words;
}
function count(markdown: string): number {
  const text = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:```|~~~).*$/gm, " ")
    // Indentation the visual editor wrote as a character.
    .replace(/&#(?:9|32);/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?[a-z][^>\n]*>/gi, " ")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/!?\[([^\]\n]*)\]\[[^\]\n]*\]/g, "$1")
    .replace(/^\s*\[[^\]\n]+\]:\s*\S+.*$/gm, " ")
    .replace(
      /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g,
      (_, target, label) => label || target,
    )
    .replace(/<(?:https?:|mailto:)[^>\s]+>/gi, " ")
    .replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+[.)])(?=\s)/gm, " ")
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, " ")
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, " ")
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "$1 ")
    .replace(/[|*~`#>]/g, " ");
  // Whitespace-separated words with at least one letter or digit, counted in
  // one pass rather than splitting a long text into an array first.
  return text.match(/\S*[\p{L}\p{N}]\S*/gu)?.length ?? 0;
}
