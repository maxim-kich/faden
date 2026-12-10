# Import and export

## Import

**Import files…** in the **New file** dialog, or **Import folder…** in the
**New folder** dialog, brings Markdown into your workspace: at the top level,
or into the folder the dialog was opened for. In the desktop app, they are
called **Open files…** and **Open folder…**.

- Faden reads `.md`, `.markdown` and `.txt` files, up to 2 MB each, in UTF-8.
  Other files in the selection are skipped. A file over 2 MB, or one that
  isn't valid UTF-8, stops the whole import, and nothing is imported.
- An imported folder keeps the folders its files are in. Folders with no
  file Faden can read are left out.
- In the desktop app, a folder can hold up to 1,000 files and 50 MB.

You can't drag files into Faden from your computer; drag-and-drop works
inside the file panel.

In the desktop app, an opened file stays linked to the file on your
computer. Your edits are saved in Faden as you type; **Save selected file**
(Ctrl+S) writes them back to that file, and **Save as…** writes a new one. Faden never
writes to your files by itself, and refuses to save over a file that changed
outside Faden.

## Export

**Export…** in the File menu, or in a folder's **…** menu.

**What to export:**

- **This file**;
- **a folder**, compiled into one manuscript in the order of the file list;
- **All files**.

**Formats:** Word (`.docx`), PDF, EPUB, HTML and Markdown.

**Options:**

- **Each file starts a new chapter**, when you export a folder.
- **Standard manuscript format**, for Word: 12 pt Times New Roman, double
  spaced, 1-inch margins and page numbers.
- **Include web images**, for Word, EPUB and PDF, when a document shows
  pictures from the web. Faden then downloads them into the export. It is off
  each time you open Export; without it, a picture's description is used.

In the web app, PDF opens your browser's print dialog: choose **Save as
PDF** there.

Export makes a copy. To keep your whole workspace, with its folders, version
history and settings, make a backup instead: see
[Where your writing is stored](storage-and-backups.md).
