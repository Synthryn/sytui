import { createElement } from "react";
import { Text, run } from "../dist/index.js";
import { TextSelectionController } from "../dist/controllers/index.js";

// `Text selectable` is how text becomes selectable on the direct path.
await run(createElement(Text, { selectable: true }, "selectable words on one line"), {
  textSelection: new TextSelectionController({ active: true }),
}).waitUntilExit();
