// Page glyphs have no raster surface (the text is font-mono: sans text would be pixels); an opaque dialog must still erase them.
import { createElement as h } from "react";
import { Dialog, Modal, run } from "@synthryn/sytui";

await run(
  h(
    "view",
    { className: "flex flex-col" },
    h(
      "text",
      { className: "font-mono" },
      Array.from({ length: 24 }, () => "X".repeat(80)).join("\n"),
    ),
    h(
      Modal,
      { isOpen: true },
      h(
        Dialog,
        { "aria-label": "DIALOG", className: "w-40 p-2 bg-slate-700 rounded-lg shadow-lg" },
        h("text", { className: "font-mono" }, "DIALOG"),
        h("text", { className: "font-mono" }, "body"),
      ),
    ),
  ),
).waitUntilExit();
