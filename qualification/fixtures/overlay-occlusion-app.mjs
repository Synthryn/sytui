// Page glyphs have no raster surface; an opaque dialog must still erase them.
import { createElement as h } from "react";
import { Dialog, Modal, run } from "sytui";

await run(
  h(
    "view",
    { className: "flex flex-col" },
    h("text", null, Array.from({ length: 24 }, () => "X".repeat(80)).join("\n")),
    h(
      Modal,
      { isOpen: true },
      h(
        Dialog,
        { "aria-label": "DIALOG", className: "w-40 p-2 bg-slate-700 rounded-lg shadow-lg" },
        h("text", null, "DIALOG"),
        h("text", null, "body"),
      ),
    ),
  ),
).waitUntilExit();
