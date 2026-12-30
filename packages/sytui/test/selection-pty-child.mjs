import { createElement } from "react";
import { Text, run } from "../dist/index.js";
import { TextSelectionController } from "../dist/controllers/index.js";

await run(createElement(Text, { selectable: true }, "selectable words on one line"), {
  copyHosts: (process.env.COPY_HOSTS ?? "rex,herdr").split(","),
  textSelection: new TextSelectionController({ active: true }),
}).waitUntilExit();
