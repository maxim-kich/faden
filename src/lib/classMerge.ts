// Of two Tailwind classes for the same thing the later one counts, so that a
// component's own classes give way to those it is given. By default
// tailwind-merge knows all of Tailwind. Here it is told only of what Faden
// uses, because all of this loads before a writer can start.
// tests/class-merge.test.js compares every two classes in src/ with what the
// default does with them, and fails when one is missing here.
import { createTailwindMerge, validators } from "tailwind-merge";

const {
  isAny,
  isArbitraryLength: length,
  isArbitraryValue: custom,
  isArbitraryVariable: variable,
  isNumber: number,
  isTshirtSize: tshirt,
} = validators;
const spacing = ["px", "auto", "full", "none", number, custom, variable];
/** Classes made of a name and a size, such as `gap-2`. */
const plain =
  "gap gap-x gap-y size w min-w max-w h min-h max-h p px py pt pb pl pr m mx my ml mr mt mb inset inset-x inset-y top right bottom left opacity underline-offset outline-offset translate-x translate-y rotate z basis";
const withSize = ["fit", "min", "max", tshirt, validators.isFraction];

export const merge = createTailwindMerge(() => ({
  cacheSize: 500,
  theme: {},
  classGroups: {
    ...Object.fromEntries(
      plain
        .split(" ")
        .map((name) => [name, [{ [name]: [...spacing, ...withSize] }]]),
    ),
    display: [
      "block",
      "inline",
      "flex",
      "inline-flex",
      "grid",
      "table",
      "contents",
      "hidden",
    ],
    position: ["static", "fixed", "absolute", "relative", "sticky"],
    visibility: ["visible", "invisible"],
    flex: [{ flex: [number, "auto", "none"] }],
    "flex-direction": [{ flex: ["row", "col", "row-reverse", "col-reverse"] }],
    grow: ["grow", { grow: [number] }],
    shrink: ["shrink", { shrink: [number, custom] }],
    "grid-cols": [{ "grid-cols": [number, custom] }],
    "align-items": [
      { items: ["start", "end", "center", "baseline", "stretch"] },
    ],
    "justify-content": [
      { justify: ["start", "end", "center", "between", "normal"] },
    ],
    overflow: [{ overflow: ["auto", "hidden", "visible"] }],
    "overflow-x": [{ "overflow-x": ["auto", "hidden", "visible"] }],
    "overflow-y": [{ "overflow-y": ["auto", "hidden", "visible"] }],
    "text-overflow": ["truncate"],
    sr: ["sr-only"],
    "line-clamp": [{ "line-clamp": [number, "none"] }],
    whitespace: [{ whitespace: ["normal", "nowrap", "pre-wrap"] }],
    "font-size": [{ text: ["base", tshirt, length] }],
    "font-weight": [{ font: ["normal", "medium", "semibold", "bold"] }],
    "font-family": [{ font: [isAny] }],
    leading: [{ leading: ["none", "relaxed", number] }],
    tracking: [{ tracking: [isAny] }],
    wrapping: [{ text: ["balance", "pretty", "wrap", "nowrap"] }],
    "text-alignment": [{ text: ["left", "center", "right"] }],
    "text-color": [{ text: [isAny] }],
    "bg-color": [{ bg: [isAny] }],
    fill: [{ fill: [isAny] }],
    cursor: [{ cursor: [isAny] }],
    "transform-origin": [{ origin: [isAny] }],
    rounded: [
      "rounded",
      { rounded: ["none", "full", tshirt, custom, variable] },
    ],
    shadow: ["shadow", { shadow: ["none", tshirt, custom, variable] }],
    "ring-w": ["ring", { ring: [number, length] }],
    "ring-color": [{ ring: [isAny] }],
    "ring-offset-color": [{ "ring-offset": [isAny] }],
    "border-w": ["border", { border: [number, length] }],
    "border-w-t": ["border-t"],
    "border-w-r": ["border-r"],
    "border-w-b": ["border-b"],
    "border-w-l": ["border-l"],
    "border-color": [{ border: [isAny] }],
    "border-color-t": [{ "border-t": [isAny] }],
    "border-color-l": [{ "border-l": [isAny] }],
    "outline-w": ["outline", { outline: [number] }],
    "outline-style": [{ outline: ["solid", "none", "hidden"] }],
    "outline-color": [{ outline: [isAny] }],
    transition: [
      "transition",
      { transition: ["colors", "opacity", "transform", "none", custom] },
    ],
  },
  conflictingClassGroups: {
    size: ["w", "h"],
    gap: ["gap-x", "gap-y"],
    p: ["px", "py", "pt", "pb", "pl", "pr"],
    px: ["pl", "pr"],
    py: ["pt", "pb"],
    m: ["mx", "my", "ml", "mr", "mt", "mb"],
    mx: ["ml", "mr"],
    my: ["mt", "mb"],
    inset: ["inset-x", "inset-y", "top", "right", "bottom", "left"],
    "inset-x": ["left", "right"],
    "inset-y": ["top", "bottom"],
    flex: ["basis", "grow", "shrink"],
    overflow: ["overflow-x", "overflow-y"],
    "line-clamp": ["display", "overflow"],
    "font-size": ["leading"],
    "border-w": ["border-w-t", "border-w-r", "border-w-b", "border-w-l"],
    "border-color": ["border-color-t", "border-color-l"],
  },
  conflictingClassGroupModifiers: { "font-size": ["leading"] },
  orderSensitiveModifiers: [
    "*",
    "**",
    "before",
    "after",
    "file",
    "placeholder",
  ],
}));
