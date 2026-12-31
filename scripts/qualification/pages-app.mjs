// The app under kitty-pages.py: two pages, switched with the keys 1 and 2, and boxes that touch.
// It writes the rectangle of the boxes that must look like one to the file named on the command line.
import { writeFileSync } from "node:fs";
import { createElement as h, useState } from "react";
import { Badge, Button, Checkbox, Input, Markdown, Switch, TextField, run } from "@synthryn/sytui";

const [first, out] = process.argv.slice(2);

const controls = () =>
  h(
    "div",
    { className: "flex flex-col items-start gap-1" },
    h(
      "div",
      { className: "flex flex-row items-center gap-[2ch]" },
      h(Button, null, "Save"),
      h(Button, { variant: "secondary" }, "Cancel"),
      h(Badge, null, "New"),
    ),
    h(TextField, { "aria-label": "Name", defaultValue: "Find" }, h(Input)),
    h(Checkbox, { defaultSelected: true }, "Remember me"),
    h(Switch, { defaultSelected: true }, "Notifications"),
  );

const writing = () =>
  h(
    "div",
    { className: "flex flex-col w-[60ch] p-2 rounded-lg border bg-card" },
    h(Markdown, {
      source:
        "# A heading\n\nSome **bold** words.\n\n| Name | State |\n| --- | --- |\n| Ada | ok |\n\n```ts\nconst answer = 42;\n```",
    }),
  );

const box = (key, className) => h("div", { key, className: `bg-primary ${className}` });

/** A ref: writes the rectangle of its element once that is laid out. */
function writeRect(element) {
  const timer = setInterval(() => {
    const rect = element.getRect();
    if (rect === null) return;
    clearInterval(timer);
    writeFileSync(out, JSON.stringify(rect));
  }, 100);
  return () => clearInterval(timer);
}

function App() {
  const [page, setPage] = useState(first);
  return h(
    "div",
    {
      autoFocus: true,
      tabIndex: 0,
      className: "flex flex-col items-start w-full h-full gap-4 p-4 bg-background text-foreground",
      onKeyDown: (event) => {
        if (event.key === "1" || event.key === "2") setPage(event.key);
      },
    },
    h(
      "div",
      { className: "flex flex-row", ref: writeRect },
      box("a", "w-[7ch] h-8"),
      h(
        "div",
        { key: "b", className: "flex flex-col" },
        box("c", "w-[9ch] h-4"),
        box("d", "w-[9ch] h-4"),
      ),
      box("e", "w-[5ch] h-8"),
    ),
    page === "1" ? controls() : writing(),
  );
}

await run(h(App)).waitUntilExit();
