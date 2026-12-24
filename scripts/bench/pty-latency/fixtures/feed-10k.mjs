// 10,000-message (SYTUI_BENCH_ITEMS) transcript in a VirtualFeed: wrapped text of one to nine rows, opened at the
// newest message. The bench scrolls it with wheel reports, up through the history and back.
import { createElement as h } from "react";
import { VirtualFeed, run } from "@synthryn/sytui";

const COUNT = Number(process.env.SYTUI_BENCH_ITEMS ?? 10_000);
const messages = Array.from({ length: COUNT }, (_, id) => ({ id, words: 4 + ((id * 7) % 40) * 3 }));
const renderMessage = (message) =>
  h(
    "div",
    { className: "px-1 pb-1" },
    `msg ${message.id}: ${"lorem ipsum dolor ".repeat(Math.ceil(message.words / 3))}`,
  );

await run(
  h(VirtualFeed, {
    "aria-label": "Transcript",
    items: messages,
    getKey: (message) => message.id,
    renderItem: renderMessage,
    className: "flex flex-col h-full w-full",
  }),
);
