# Where your writing is stored

Faden has no accounts and no server that keeps your writing. It saves on your
own device, as you type. That also means nobody else has a copy: **make
backups**.

Settings → Storage and backup shows where your writing is saved and when,
your last backup, version history and the space it uses.

## In the web app

Your writing is saved in the browser's own storage (IndexedDB), for
writer.fdn.md only. It doesn't sync between browsers or devices.

You can have Faden open in several tabs or windows. What you write in one
shows in the others, without a reload. A tab that holds changes it hasn't
saved yet, or where you are in the middle of something (a dialog, a title,
dictation), waits until that is done. If the same text was changed in two
tabs before either could catch up, the tab that comes second says that its
changes aren't saved, and nothing saved is replaced.

If the file you have open is deleted in another tab, its text stays on the
page in grey, and can't be changed. **Keep it** brings the file back, with the
text you see if it is no longer in the trash. If you close the message,
another file opens. If the file is brought back in the other tab, you can go
on with it here. A Scroll simply no longer shows a file that was deleted.

Browsers may clear a site's storage when the device runs low on space. Faden
asks the browser to keep its storage. Most browsers decide by themselves,
from how you use the site; installing Faden usually helps. Where the browser
asks you instead, Faden asks only when you press **Protect** or make a
backup. Settings → Storage and backup says whether your writing is
protected.

Even protected storage is gone when you clear the site's data yourself, or
use a private window. Make backups now and then.

## In the desktop app

Your writing is saved in the app's data folder. For a new install, that is:

- Linux: `~/.config/Faden`, or `Faden` in `$XDG_CONFIG_HOME` if that is set
- macOS: `~/Library/Application Support/Faden`
- Windows: `%APPDATA%\Faden`

The data folder also holds:

- `backups/`: automatic backups, written every 10 minutes while your writing
  changes and when you close the window. The newest three are kept.
- `before-restore/`: the safety copies a restore makes (see below).

Don't edit the files in the data folder by hand.

## Backups

**Back up** (Settings → Storage and backup) downloads one file,
`faden-workspace.json`. It holds everything: your files and folders, their
order, version history, settings, keybindings and writing goals.

Keep backups somewhere other than the device you write on. Faden reminds you
when you have never made one, or your last one is more than 30 days old.

**Restore** reads a backup and replaces your current writing with it. Before
it does, Faden keeps a safety copy of the writing it replaces, and also
downloads one (`faden-before-restore.json`). Right after a restore, **Undo
restore** brings your writing back. Later, Settings → Storage and backup →
**Safety copies** can download or bring back any of the last three.

A desktop app's automatic backup is an ordinary backup file: restore it the
same way.

## The trash

A file you delete goes to the trash with its version history and comments, and
stays there for 30 days. While there is something in it, **Trash** is at the
foot of the file panel, and at the end of the file list that opens beside the
closed panel. It opens the list of deleted files:

- **Bring back** puts a file back in its old folder, or at the top level if
  that folder is gone. If another file has its name by now, it gets a number.
  **Open** then takes you to it.
- **Delete now** removes it from the trash for good, after asking once more.

The trash is only on this device, and **it isn't part of a backup**. Files in
it still take up space; **Space used** counts them. If there is no room for a
copy, or the trash can't be opened, Faden says so and asks before it deletes a
file for good.

After a restore, a file you deleted may be in your writing again. If its text
is the same, the trash doesn't list it; if it differs, the trash still has the
text you deleted.

## Version history

Each file keeps earlier versions of itself, recorded as you write. Open
**Version history** (Ctrl+Alt+Shift+H) to see them, compare one with the
current text, restore it, or give it a name. **Show changes** marks additions
and removals since the selected version. **Duplicate** makes a new file from a
version, with the versions before it, and leaves the original file as it is.

Automatic versions thin out as they age. Faden keeps:

- every version from the last hour;
- the newest version of each hour of the last day;
- the newest version of each day, for 30 days. Settings → Storage and backup
  → **Keep automatic versions** changes that to 7 or 90 days, or a year.

Named versions are kept until you delete them. An old automatic version can
go, even if it is a file's only one: give a version a name to keep it. If a
file's history grows past about 40 MB, its oldest automatic versions go
first, however recent, until it fits.

To free space, open the Version history row in Settings: it lists each file's
history, largest first, and **Clean up** removes automatic versions older
than an age you choose, always keeping each file's newest version. Removed
versions can't be brought back, so Faden offers a backup first.

## Moving to another device or browser

1. In the old place: Settings → Storage and backup → **Back up**.
2. In the new place: Settings → Storage and backup → **Restore**, and choose
   the file.

This works between the web app and the desktop app in both directions.

## If your writing can't be opened

If what is saved can't be read, Faden doesn't open it and doesn't write over
it. It shows "Your writing couldn’t be opened", with **Try again**,
**Download saved workspace** and **Restore backup**. Download first: the
download holds what can still be read, and names any version history it had
to leave out.

**Restore backup** works as everywhere else when the saved writing can
still be read: Faden keeps and downloads a safety copy first. When it can't
be read, no safety copy can be made, and Faden asks before it goes on
without one.

## Newer and older versions

Saved writing and backups carry a format number. A version of Faden opens
every format up to its own, so a backup made by a newer release opens in an
older one as long as the format hasn't changed. Writing saved in a newer
format is never overwritten by an older version: it says so and asks you to
update.
