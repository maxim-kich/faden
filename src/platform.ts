/** Platform-specific shortcut labels; never show both ⌘ and Ctrl. */
export const mac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent,
  );
export const mod = mac ? "⌘" : "Ctrl";
const macKeys: Record<string, string> = { Alt: "⌥", Shift: "⇧" };
export function shortcut(...keys: string[]) {
  return [mod, ...keys.map((k) => (mac && macKeys[k]) || k)].join(
    mac ? "" : "+",
  );
}
