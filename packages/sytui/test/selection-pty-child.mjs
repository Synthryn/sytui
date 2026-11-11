import { createElement } from "react";
import { run } from "sytui";
import { TextSelectionController } from "@sytui/controllers";

// The `selectable` text property is the only way to mark text selectable on the direct path.
await run(createElement("text", { selectable: true }, "selectable words on one line"), {
  textSelection: new TextSelectionController({ active: true }),
}).waitUntilExit();
