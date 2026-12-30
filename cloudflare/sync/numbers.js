/** A whole number as it is written in a header or an address: no sign, no
 *  zeros in front, and one that JavaScript holds exactly. Else null. */
export function numberOf(text) {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(text ?? "")) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}
