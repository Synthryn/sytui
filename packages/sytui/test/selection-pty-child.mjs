import { createElement } from "react";
import { Text, run } from "sytui";
import { TextSelectionController } from "../src/controllers/index.ts";

// `Text selectable` is how text becomes selectable on the direct path.
await run(createElement(Text, { selectable: true }, "selectable words on one line"), {
  textSelection: new TextSelectionController({ active: true }),
}).waitUntilExit();
