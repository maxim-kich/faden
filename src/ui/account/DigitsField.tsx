// A field for digits in two groups. The space between them comes and goes by
// itself, and the caret stays where it was.
import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type RefObject,
} from "react";
import { Input } from "@/components/ui/input";
import { caretAfter, digitsOf, spaced } from "../../core/account/typed";

export function DigitsField({
  ref,
  group,
  digits,
  onDigits,
  ...props
}: ComponentProps<typeof Input> & {
  ref: RefObject<HTMLInputElement | null>;
  /** How many digits a group has. */
  group: number;
  digits: string;
  onDigits: (digits: string) => void;
}) {
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current !== null)
      ref.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [digits, ref]);
  return (
    <Input
      ref={ref}
      inputMode="numeric"
      spellCheck={false}
      value={spaced(digits, group)}
      onChange={({ target }) => {
        const upTo = target.value.slice(0, target.selectionStart ?? 99);
        caret.current = caretAfter(digitsOf(upTo, group).length, group);
        onDigits(digitsOf(target.value, group));
      }}
      {...props}
    />
  );
}
