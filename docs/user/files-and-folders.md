# Files and folders

Your writing in Faden is a set of Markdown files, which you can put in
folders. Everything lives in one workspace.

## Creating, renaming and deleting

- **New file** and **New folder** are at the top of the file panel. A
  folder's **…** menu can also make a file or folder inside it. A new file
  opens ready to type in.
- **Rename**, **Move** and **Delete** are in each file's and folder's **…**
  menu, and for the open file in the **File** menu at the top.
- A deleted file goes to the trash with its version history and comments, and
  stays there for 30 days. **Trash**, at the foot of the file panel, can bring
  it back (see [The trash](storage-and-backups.md#the-trash)). Faden asks
  before it moves a file there.
- A folder can only be deleted when no file is left in it or in its
  folders. Empty folders inside it go with it.

## Moving and ordering

Drag a file or folder in the file panel. Drop it on a folder to move it
inside, or on the edge between two rows to place it there. The order you
choose is the order a folder is exported in. A new file or folder comes last,
and so does one you move into another folder.

To put something after an open folder, drop it below the last row in that
folder.

Without a mouse: focus a row and press Alt+↑ or Alt+↓, or use **Move up**
and **Move down** in its **…** menu. **Move…** picks a folder from a list.

When you rename or move a file, links to it in your other files are updated.
See [Links between files](links.md).

## Finding things

- **Search** at the top of the file panel finds files by their text as you
  read it, without Markdown marks, with a snippet of each match.
- **Go to file** (Ctrl+O) jumps to a file by name.
- **Find** (Ctrl+F) and **Find and replace** (Ctrl+H; ⌘⌥F on a Mac) work in
  the open file.
- **Replace in all files** (Ctrl+Shift+H) shows every change before you make
  it. Each changed file keeps its earlier text in version history.

**Hide files** hides the file panel and leaves a narrow strip of buttons at
the window's left edge; **Show files** there brings it back.

## Writing

- The visual editor shows formatting as you type. The views card at the
  window's right edge switches what you see: **Version history**, **Find**,
  **Markdown**, which shows the Markdown text instead, for anything the
  visual editor can't show, and **Formatting**, which shows or hides the
  formatting bar. Each file remembers its own view on this device. On a
  phone, these are in the file menu (⋯, top right).
- In Markdown you type the marks yourself (`#`, `-`, `**`), so there is no
  formatting bar; Ctrl+K still inserts a link. On a phone the bar stays, with
  the microphone, **Undo**, **Redo** and the proofread button.
- Text from the visual editor that only looks like a mark at the start of a
  line, such as `1986. A year` or `- x`, has a `\` in it in Markdown
  (`1986\. A year`), so it stays text. The visual editor and exports to Word,
  PDF, EPUB and HTML don't show the `\`.
- **Focus mode** (Ctrl+Shift+F) shows only your writing. It is in the views
  card too, or on a phone in the file menu, and Esc leaves it. Settings →
  Appearance → Focus sets how it looks: **Hyper focus** highlights the
  paragraph you are writing and keeps it in the middle of the screen, and
  **Full screen** fills the screen. Both are on to start with.
- Click the word count for the file's reading time and a word target with an
  optional deadline. The statistics button shows the words you wrote today, a
  daily goal and the last 14 days.

## Keyboard shortcuts

| Command               | Shortcut              |
| --------------------- | --------------------- |
| Settings              | Ctrl+,                |
| Go to file            | Ctrl+O                |
| Go back               | Alt+← (⌘[ on a Mac)   |
| Find                  | Ctrl+F                |
| Find and replace      | Ctrl+H (⌘⌥F on a Mac) |
| Replace in all files  | Ctrl+Shift+H          |
| Insert link           | Ctrl+K                |
| Focus mode            | Ctrl+Shift+F          |
| Version history       | Ctrl+Alt+Shift+H      |
| Turn off your own CSS | Ctrl+Shift+,          |

Settings → Keybindings lists every shortcut and lets you change most of
them. Some are fixed: the editor's own keys (Undo, Redo, copy and paste,
formatting), moving a file with Alt+↑ and Alt+↓, and the shortcut that turns
off your own CSS. Settings lists them too. Keys
another shortcut already uses swap with it, and a changed shortcut has a
button to reset it.
