// The scene both motion verifiers draw (the cell route's in motion.ts, the Kitty route's in
// kitty-motion.ts through kitty-child.ts). Opacity blends with what is behind the node, so the
// probe sits on a backdrop; the padding keeps a bounce's upward hop inside the viewport. The spin
// keyframes rotate a single glyph, so they run on the text node itself.
import { createElement as h, type ReactElement } from "react";

/** What an app writes to define its own animation; a class naming it must play it. */
export const WIGGLE_THEME =
  "@theme { --animate-wiggle: wiggle 1s ease-in-out infinite; @keyframes wiggle { 0%, 100% { transform: rotate(-3deg); opacity: 1; } 50% { transform: rotate(3deg); opacity: 0.5; } } }";

export const HOVER_COLOR = "bg-red-500 hover:bg-blue-500";
export const HOVER_FADE = "bg-red-500 hover:opacity-50";

export const motionScene = (classes: string): ReactElement => {
  const onText = classes.includes("animate-spin");
  const padded = classes.includes("animate-bounce");
  return h(
    "view",
    {
      className: `w-[640px] h-[384px] ${padded ? "pt-[32px]" : ""} bg-zinc-800 text-zinc-400`,
    },
    h(
      "view",
      {
        className: `w-[160px] h-[64px] ${onText ? "" : classes}`,
        onPress: () => undefined,
        role: "region",
        "aria-label": "probe",
      },
      h("text", { className: onText ? classes : "" }, "x"),
    ),
  );
};
