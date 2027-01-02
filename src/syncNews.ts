// What sync has to say, and how the writer answers: all that the screens know of
// it. It loads with the account button and has none of sync's code, which fills
// it once it has loaded (syncWriting.ts).
import type { Answers, SyncNews } from "./core/sync/news";
export type {
  FileHere,
  JoinedNews,
  Standing,
  SyncNews,
} from "./core/sync/news";
export type { Left, Round } from "./core/sync/rounds";

let news: SyncNews | null = null;
const listeners = new Set<() => void>();
/** The same object until something changes. Null until it is known, and while
 *  nobody is signed in with keys that work. */
export const syncNews = () => news;
export function onSyncNews(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}
export function tellNews(next: SyncNews | null) {
  news = next;
  listeners.forEach((tell) => tell());
}

const nobody = async () => false;
/** Before sync has loaded there is nothing to answer. */
const noAnswers: Answers = {
  join: nobody,
  deletions: nobody,
  later: nobody,
  closeJoined: nobody,
  leaveOff: nobody,
  switchOn: nobody,
  switchOff: nobody,
  tryAgain: () => {},
};
export const answerSync: Answers = { ...noAnswers };
export const answerWith = (its: Answers = noAnswers) =>
  void Object.assign(answerSync, its);
