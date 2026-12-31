// The app under kitty-input-method.py: a field and a text area that already hold text, one after the
// other, with a green caret. It writes the file named on the command line once it has drawn.
import { writeFileSync } from "node:fs";
import { createElement as h, useEffect } from "react";
import { Input, TextArea, TextField, run } from "@synthryn/sytui";

const [out] = process.argv.slice(2);

function App() {
  useEffect(() => writeFileSync(out, "ready"), []);
  return h(
    "div",
    { className: "flex flex-col items-start w-full h-full gap-4 p-8 bg-background" },
    h(
      TextField,
      { "aria-label": "Name", autoFocus: true, defaultValue: "日本" },
      h(Input, { className: "caret-[#00ff00]" }),
    ),
    h(
      TextField,
      { "aria-label": "Notes", defaultValue: "ab\n日本" },
      h(TextArea, { className: "caret-[#00ff00]" }),
    ),
  );
}

await run(h(App)).waitUntilExit();
