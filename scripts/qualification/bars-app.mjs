// The app under kitty-letters.py: letters in cells beside progress bars that are drawn as pictures.
// Each line is a label, a bar and what follows it; the last bar fills up and stops at 97 percent.
import { createElement as h, useEffect, useState } from "react";
import { Button, ProgressBar, run } from "@synthryn/sytui";

const line = (value, barWidth) => [
  h("span", { key: "label" }, `ctx ${value}%`),
  h(
    "div",
    { key: "bar", className: "flex flex-row items-center shrink-0 pl-1" },
    h(ProgressBar, { "aria-label": "Context", value, barWidth }),
  ),
  h("span", { key: "after" }, "|after"),
];

const row = (key, ...children) =>
  h("div", { key, className: "flex flex-row items-center" }, ...children);

function App() {
  const [value, setValue] = useState(1);
  useEffect(() => {
    if (value >= 97) return undefined;
    const timer = setTimeout(() => setValue(value + 8), 50);
    return () => clearTimeout(timer);
  }, [value]);
  return h(
    "div",
    { className: "flex flex-col w-full h-full bg-background text-foreground" },
    ...[1, 18, 50, 99].map((still) => row(still, ...line(still, 5))),
    row("wide", ...line(18, 20)),
    row(
      "button",
      h(
        Button,
        {
          variant: "quiet",
          size: "small",
          className: ({ defaultClassName }) => `${defaultClassName} -mx-[0.5ch] px-[0.5ch]`,
        },
        h("div", { className: "flex flex-row items-center" }, ...line(18, 5)),
      ),
    ),
    row("moving", ...line(value, 5)),
  );
}

await run(h(App), { text: "terminal" }).waitUntilExit();
