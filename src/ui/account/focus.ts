/** Gives the focus back once a window or menu of the account is gone: to what
 *  had it, or to the account button, which signing in and out replaces. Over
 *  Settings, whose rows go too, to the section that is shown. */
export function focusAccountButton(before?: Element | null) {
  setTimeout(() => {
    const has = document.activeElement;
    // Settings has it itself once the button that had it is gone.
    const lost =
      !has || has === document.body || has.matches(".settings-dialog");
    if (!lost) return;
    const to =
      before?.isConnected && before !== document.body
        ? before
        : (document.querySelector(
            '.settings-dialog [role="tab"][data-state="active"]',
          ) ?? document.querySelector(".account-avatar")?.closest("button"));
    (to as HTMLElement | null)?.focus({ preventScroll: true });
  });
}
