import { createElement as h, useEffect, useState } from "react";
import { Markdown, VirtualFeed, run } from "@synthryn/sytui";

// A chat-like feed whose last reply streams word by word: bubbles with a background and rounded
// corners, text wrapped to the width.
const WORDS =
  "quick agent reads the plans calm so by edit every transcript without arrives surprise then stays order line token can any file terminal in checked".split(
    " ",
  );
const TURNS = 8;
const reply = (id, words) =>
  Array.from(
    { length: words },
    (_, index) => WORDS[(index * 7 + index * index + id) % WORDS.length],
  ).join(" ");

function Screen() {
  const [words, setWords] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setWords((count) => count + 3), 30);
    return () => clearInterval(timer);
  }, []);
  const items = Array.from({ length: TURNS }, (_, id) => ({
    id,
    text: id === TURNS - 1 ? `${reply(id, words)} ENDMARK` : reply(id, 200),
  }));
  return h(
    "div",
    { className: "flex h-full w-full flex-col" },
    h(VirtualFeed, {
      className: "min-h-0 flex-1",
      items,
      getKey: (item) => item.id,
      renderItem: (item) =>
        h(
          "div",
          { className: "mb-1 rounded-xl bg-muted px-3 py-1" },
          h(Markdown, { source: `m${item.id} ${item.text}`, streaming: item.id === TURNS - 1 }),
        ),
    }),
    h("div", { style: { height: "3rem" } }, "composer"),
  );
}

const handle = run(h(Screen), {
  advanced: {
    onRead(receipt) {
      for (const event of receipt.events) {
        if (event.type === "text" && event.text === "q") setTimeout(() => handle.exit(), 0);
      }
    },
  },
});
