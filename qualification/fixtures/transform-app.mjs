// Qualification fixture: one 10x4-cell red card, styled by SYTUI_QUAL_CLASSES, on a dark
// backdrop. The card sits two cells in from the left and one row down, so a translation in
// any direction stays on screen. `hover:` classes are driven by the harness moving the pointer.
import process from "node:process";
import { createElement as h } from "react";
import { run } from "@synthryn/sytui";

const classes = process.env.SYTUI_QUAL_CLASSES ?? "";
// The spin keyframes rotate a single glyph, so `animate-spin` runs on the text node itself.
const onText = classes.includes("animate-spin");

await run(
  h(
    "view",
    { className: "w-full h-full bg-zinc-900 p-[16px]" },
    h(
      "view",
      {
        className: `w-[80px] h-[64px] ml-[96px] mt-[16px] rounded-lg bg-[#ff0000] ${onText ? "" : classes}`,
        onPress: () => undefined,
        role: "region",
        "aria-label": "card",
      },
      onText ? h("text", { className: classes }, "x") : h("text", {}, ""),
    ),
  ),
).waitUntilExit();
