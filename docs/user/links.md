# Links between files

A link in one file can open another. Faden writes them as ordinary Markdown
links, so they keep working in other Markdown tools.

## Adding a link

Press Ctrl+K, or use the link button. Search for one of your files, or type
a web address, with or without `https://`. A path such as `../Notes.md` goes
in the field below the search. A file you pick
is linked by its path relative to the current file:

```markdown
See [the outline](../Plans/Outline.md).
```

The `.md` can be left off. A file whose name matches exactly, upper and lower
case included, comes first; otherwise case doesn't matter, as long as only
one file fits.

Links may point to your own files, to web addresses (`https://` or
`http://`), or to email addresses (`mailto:`). In the web app, an email link
opens your email program; the desktop app doesn't open email links.

A web or email address typed in Markdown is a link too. Once you edit the
file outside Markdown, Faden writes that link in full, as in
`[www.example.com](http://www.example.com)`. It opens the same page.

## Opening a link

Ctrl+click the link, press Ctrl+Enter with the cursor in it, or choose
**Open** in the small bar that appears over it. **Go back** (Alt+←, or ⌘[
on a Mac) returns to where you were.

A link that matches no file says so: "This link does not match a file."

## Renaming and moving

When you rename or move a file, Faden updates ordinary Markdown links to it
in your other files, and the links inside the moved file itself. Each file it
changes keeps its earlier text in version history.

Not updated:

- `[[Name]]` links. Faden can follow them from the Markdown source view, but
  doesn't rewrite them.
- Links written as HTML (`<a href="…">`).
- Links that already match no file.

Links written in unusual ways may need fixing by hand, for example a file
name with escaped brackets: `[Notes](Notes\(draft\).md)`.

The part after `#` in a link is kept when a link is updated, but Faden
doesn't use it: a link to `Notes.md#Ideas` opens Notes at the top.
