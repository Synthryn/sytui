// A 5,000-line document mounted whole in a followed ScrollArea (a rendered Markdown answer): each
// key appends a token to its last line, the streaming case where only the last block changes.
import { createElement as h, useSyncExternalStore } from "react";
import { ScrollArea, run } from "sytui";

const LINES = 5000;
const BLOCK_LINES = 10;
let tokens = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Tail() {
  const value = useSyncExternalStore(subscribe, () => tokens);
  return h("text", null, `tail ${"token ".repeat(value)}`);
}

const blocks = Array.from({ length: LINES / BLOCK_LINES }, (_, block) =>
  h(
    "view",
    { key: block, direction: "column" },
    ...Array.from({ length: BLOCK_LINES }, (_, line) =>
      block === LINES / BLOCK_LINES - 1 && line === BLOCK_LINES - 1
        ? h(Tail, { key: line })
        : h(
            "text",
            { key: line },
            `Line ${block * BLOCK_LINES + line}: the retained engine re-solves only what changed.`,
          ),
    ),
  ),
);
run(h(ScrollArea, { followEnd: true, offsetRow: LINES }, ...blocks), {
  interactionOptions: {
    onKey: () => {
      tokens += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
