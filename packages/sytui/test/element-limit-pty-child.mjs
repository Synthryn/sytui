import { createElement as h, useState } from "react";
import { ErrorBoundary, Markdown, run } from "@synthryn/sytui";

const many = Number(process.env.SYTUI_TEST_MANY);
const kind = process.env.SYTUI_TEST_CONTENT;

const lines = (count, name = "Line") =>
  Array.from({ length: count }, (_, index) => `${name} ${index} is **bold**.`).join("\n\n");

/** Boxes of a hundred rows, so that the tree is as deep as in an app. */
function List({ count }) {
  const boxes = [];
  for (let from = 0; from < count; from += 100) {
    const size = Math.min(100, count - from);
    boxes.push(
      h(
        "div",
        { key: from },
        Array.from({ length: size }, (_, index) =>
          h("span", { key: index }, `row ${from + index}`),
        ),
      ),
    );
  }
  return h("div", null, boxes);
}

const messages = (count) =>
  Array.from({ length: count }, (_, index) =>
    h(Markdown, { key: index, source: lines(20, `Message ${index} line`), copyable: false }),
  );

const CONTENT = {
  list: (count) => h(List, { count }),
  markdown: (count) => h(Markdown, { source: lines(count), copyable: false }),
  messages,
};

function App() {
  const [count, setCount] = useState(5);
  const [typed, setTyped] = useState("");
  const content = CONTENT[kind](count);
  return h(
    "div",
    {
      className: "flex h-full flex-col",
      onKeyDown: (event) => {
        if (event.key === "F2") setCount(many);
        if (event.key === "F3") setCount(5);
      },
    },
    h("input", { autoFocus: true, className: "w-full shrink-0", onChange: setTyped }),
    h("p", { className: "shrink-0" }, `typed ${typed} beside ${count}`),
    h(
      "div",
      // The end of the content is what shows.
      { className: "flex min-h-0 grow flex-col justify-end overflow-hidden" },
      kind === "list"
        ? h(ErrorBoundary, { fallback: (error) => String(error), resetKeys: [count] }, content)
        : content,
    ),
  );
}

await run(h(App)).waitUntilExit();
