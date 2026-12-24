// A 5,000-line Markdown transcript in a VirtualFeed: each key appends a token to the last
// paragraph, the streaming case where only the last block changes. It is windowed because
// 5,000 mounted paragraphs are over the element bound.
import { createElement as h, useSyncExternalStore } from "react";
import { Markdown, VirtualFeed, run } from "@synthryn/sytui";

const LINES = Number(process.env.SYTUI_BENCH_LINES ?? 5000);
let tokens = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

const lines = Array.from({ length: LINES }, (_, id) => ({
  id,
  source: `Line ${id}: the **retained** engine re-solves \`only\` what changed.`,
}));

function Document() {
  const value = useSyncExternalStore(subscribe, () => tokens);
  const items = [...lines, { id: LINES, source: `tail${" token".repeat(value)}` }];
  return h(VirtualFeed, {
    "aria-label": "Transcript",
    items,
    getKey: (line) => line.id,
    renderItem: (line) => h(Markdown, { source: line.source, streaming: line.id === LINES }),
    className: "flex flex-col h-full w-full",
  });
}

await run(h(Document), {
  interactionOptions: {
    onKey: () => {
      tokens += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
