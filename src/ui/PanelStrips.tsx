import {
  Clock,
  File,
  PanelLeft,
  Plus,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Tool } from "./Tool";

/** 28px square, with the file list rows' hover. */
const look = "size-7 hover:bg-sidebar-row-hover hover:text-foreground";
/** On, like the open file's row and the open statistics button: raised,
    and it stays so under the pointer. */
const on = cn(look, "hover:bg-sidebar-row-selected", "panel-strip-on");

/** The new look: the file list, closed, as a narrow strip of buttons on the
    desk's left edge. Each opens the file list, or does what its button
    there does. */
export function FilesStrip({
  file,
  showFiles,
  searchFiles,
  newFile,
  showFile,
  openSettings,
}: {
  /** The open file's name, or the Scroll's. */
  file: string;
  showFiles: () => void;
  searchFiles: () => void;
  newFile: () => void;
  showFile: () => void;
  openSettings: () => void;
}) {
  return (
    <nav className="panel-strip files-strip" aria-label="Files">
      <div className="panel-strip-group">
        <Tool className={look} title="Show files" onClick={showFiles}>
          <PanelLeft size={16} />
        </Tool>
        <Tool className={look} title="Search files" onClick={searchFiles}>
          <Search size={16} />
        </Tool>
        <Tool className={look} title="New file" onClick={newFile}>
          <Plus size={16} />
        </Tool>
        <Tool
          title={file}
          label={`Show ${file} in the file list`}
          className={on}
          onClick={showFile}
        >
          <File size={16} />
        </Tool>
      </div>
      <div className="panel-strip-foot">
        <Tool className={look} title="Settings" onClick={openSettings}>
          <SettingsIcon size={16} />
        </Tool>
      </div>
    </nav>
  );
}

/** The new look: version history, closed, as a few buttons at the desk's
    right edge. Each opens the panel; "Save version" starts naming one
    there, and a version to restore is chosen there too. */
export function HistoryStrip({
  disabled,
  openHistory,
  saveVersion,
}: {
  /** No file to keep versions of (a Scroll with no file). */
  disabled: boolean;
  openHistory: () => void;
  saveVersion: () => void;
}) {
  return (
    <aside className="panel-strip history-strip" aria-label="Version history">
      <div className="panel-strip-group">
        <Tool
          title="Version history"
          className={on}
          disabled={disabled}
          onClick={openHistory}
        >
          <Clock size={16} />
        </Tool>
        <Tool
          className={look}
          title="Save version"
          disabled={disabled}
          onClick={saveVersion}
        >
          <Plus size={16} />
        </Tool>
        <Tool
          className={look}
          title="Restore a version"
          disabled={disabled}
          onClick={openHistory}
        >
          <RotateCcw size={16} />
        </Tool>
      </div>
    </aside>
  );
}
