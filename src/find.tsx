// Find, kept out of the initial load. It loads by itself once the page is
// idle, so it nearly always opens at once. Opened before that, a field like its
// own takes the focus, and the letters typed meanwhile go on in Find.
import { useEffect, useRef, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type FindBar from "./FindBar";
import { lazyPart } from "./lazyPart";

/** The field that stands in for Find until it is there, and whether anything was
 *  typed in it: emptied again isn't untouched. */
export const standIn: { field: HTMLInputElement | null; touched: boolean } = {
  field: null,
  touched: false,
};

export const findField = (inScroll?: boolean) => ({
  className:
    "h-7 rounded-none border-0 bg-transparent px-1 shadow-none focus-visible:ring-0 dark:bg-transparent",
  "aria-label": "Find in document",
  placeholder: inScroll ? "Find in this Scroll…" : "Find in this file…",
  spellCheck: false,
});

const unseen = { style: { visibility: "hidden" } } as const;
/** Gives a row the height it has with Find's buttons. */
const button = (
  <Button {...unseen} disabled size="icon-sm" className="icon-button" />
);
/** As large as Find will be, so that nothing moves once it is there. */
function FindOpening({
  request,
  inScroll,
  leaving,
  paused,
}: ComponentProps<typeof FindBar>) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    standIn.field = field.current;
    standIn.touched = false;
    return () => void (standIn.field = null);
  }, []);
  useEffect(() => {
    if (!request.quiet) field.current!.focus();
  }, [request.n]);
  return (
    <form
      className={`document-find ${request.replace ? "replacing" : ""}`}
      inert={leaving || paused}
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="find-row">
        <Input
          ref={field}
          {...findField(inScroll)}
          onChange={() => (standIn.touched = true)}
        />
        {button}
      </div>
      {request.replace && (
        <div className="find-replace">
          <div className="find-row">
            <Input {...findField()} {...unseen} disabled />
          </div>
          <div className="find-row find-actions">
            <Button {...unseen} disabled size="sm" />
          </div>
        </div>
      )}
      <div className="find-row find-options">{button}</div>
    </form>
  );
}

export const Find = lazyPart(() => import("./FindBar"), {
  name: "Find",
  idle: true,
  fallback: (props) => <FindOpening {...props} />,
});
