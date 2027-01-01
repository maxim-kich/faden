// What sync has to say in the file list: a card over its end, and a dot on the
// button that opens the list while it is closed.
import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { answerSync } from "../../syncNews";
import { Tool } from "../Tool";
import { openSync } from "./accounts";
import { focusAccountButton } from "./focus";
import { useNews } from "./who";
import { files } from "./words";
import "./panelNews.css";

/** What the card says. A question goes first, until it is put off. */
function useCard() {
  const news = useNews();
  const deleted = news?.standing;
  if (deleted?.is === "many-deleted" && !deleted.later)
    return {
      asks: deleted.is,
      text: `${files(deleted.files.length)} deleted on another device`,
    };
  const came = news?.joined?.came;
  if (came === undefined) return null;
  return {
    asks: "joined" as const,
    text: came
      ? `${files(came)} came from your account`
      : "Your files are together",
  };
}

export function PanelNews() {
  const card = useCard();
  return card && <Card key={card.asks} {...card} />;
}
function Card({ asks, text }: NonNullable<ReturnType<typeof useCard>>) {
  const own = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => makeRoom(own.current!), []);
  const isQuestion = asks === "many-deleted";
  const dismiss = () => {
    const stored = isQuestion ? answerSync.later() : answerSync.closeJoined();
    // What couldn't be stored stays.
    void stored.then(() => focusAccountButton()).catch(() => {});
  };
  return (
    <div ref={own} role="status" className="panel-news">
      <span>{text}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => openSync(asks)}
      >
        {isQuestion ? "Decide" : "Show"}
      </Button>
      <Tool
        title={isQuestion ? "Not now" : "Dismiss message"}
        quiet
        onClick={dismiss}
      >
        <X size={14} />
      </Tool>
    </div>
  );
}

/** Room under the list for its last file to be scrolled to above `card`. It
 *  stays when the card goes, until nothing jumps without it. */
function makeRoom(card: HTMLElement) {
  const list = card
    .closest(".sidebar")
    ?.querySelector<HTMLElement>(".file-tree-root");
  const view = list?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (!list || !view) return;
  const give = () => {
    // 8px on both sides of it, less the 25px that are free there anyway.
    const room = card.offsetHeight - 9;
    if (room > 0) list.style.paddingBottom = `${room}px`;
  };
  give();
  const resized = new ResizeObserver(give);
  resized.observe(card);
  return () => {
    resized.disconnect();
    const room = parseFloat(list.style.paddingBottom) || 0;
    const settle = () => {
      const below = view.scrollHeight - view.clientHeight - view.scrollTop;
      if (below < room && view.scrollTop > 0) return;
      view.removeEventListener("scroll", settle);
      // Another card may have come.
      if (!list.closest(".sidebar")?.querySelector(".panel-news"))
        list.style.paddingBottom = "";
    };
    view.addEventListener("scroll", settle);
    settle();
  };
}

/** "Show files", with a dot while there is a card in there. */
export function FilesTool({
  className,
  ...props
}: ComponentProps<typeof Tool>) {
  const card = useCard();
  return (
    <Tool
      {...props}
      className={cn(className, card && "has-news")}
      label={card ? `${props.title}, there is a message` : undefined}
    />
  );
}
