/** Gives the focus back once a window or menu of the account is gone: to what
 *  had it, or to the account button, which signing in and out replaces. */
export function focusAccountButton(before?: Element | null) {
  setTimeout(() => {
    const has = document.activeElement;
    if (has && has !== document.body) return;
    const to =
      before?.isConnected && before !== document.body
        ? before
        : document.querySelector(".account-avatar")?.closest("button");
    (to as HTMLElement | null)?.focus({ preventScroll: true });
  });
}
