import { createElement as h, useEffect, useState } from "react";
import { VirtualFeed, run } from "@synthryn/sytui";

// Three messages that fit the feed until a dock below it takes rows: the feed must keep its newest
// line in view. The dock arrives after the feed's first pass, as an approval panel would.
const ITEMS = [4, 5, 6].map((lines, id) => ({ id, lines }));

function Screen() {
  const [dock, setDock] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDock(true), 600);
    return () => clearTimeout(timer);
  }, []);
  return h(
    "div",
    { className: "flex h-full w-full flex-col" },
    h(VirtualFeed, {
      className: "min-h-0 flex-1",
      items: ITEMS,
      getKey: (item) => item.id,
      renderItem: (item) =>
        h(
          "div",
          { className: "border border-white p-1" },
          ...Array.from({ length: item.lines }, (_, line) =>
            h("div", { key: line }, line === item.lines - 1 ? `m${item.id} end` : `m${item.id}`),
          ),
        ),
    }),
    dock ? h("div", { style: { height: "11rem" } }, "DOCK") : null,
    h("div", { style: { height: "4rem" } }, "composer"),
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
