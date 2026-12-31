import windowDark from "./waitlist-window-dark.webp";
import windowLight from "./waitlist-window-light.webp";

/** Window light on a stone wall and an open notebook, a photo by Sevde
 *  Şen (Pexels License; see THIRD_PARTY_NOTICES.md), graded once for the
 *  light themes and once for the dark. Only decoration, so no alt text. Its
 *  styles are in waitlist.css. */
export function WindowPhoto() {
  return (
    <div className="waitlist-art">
      <img className="waitlist-photo light" src={windowLight} alt="" />
      <img className="waitlist-photo dark" src={windowDark} alt="" />
    </div>
  );
}

/** Where Faden says what it does with the name and email (Art. 13 GDPR). */
export const PRIVACY_NOTICE =
  "https://github.com/maxim-kich/faden/blob/main/PRIVACY.md#privacy-notice";
