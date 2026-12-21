// A 5,000-line Markdown answer mounted whole in a followed scroll view: each key appends a token
// to the last paragraph, the streaming case where only the last block changes.
import { createElement as h, useSyncExternalStore } from "react";
import { Markdown, run } from "@synthryn/sytui";

const LINES = Number(process.env.SYTUI_BENCH_LINES ?? 5000);
let tokens = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

const lines = Array.from(
  { length: LINES },
  (_, line) => `Line ${line}: the **retained** engine re-solves \`only\` what changed.`,
);
const settled = lines.join("\n\n");

function Document() {
  const value = useSyncExternalStore(subscribe, () => tokens);
  return h(Markdown, { source: `${settled}\n\ntail${" token".repeat(value)}`, streaming: true });
}

run(
  h(
    "div",
    {
      className: "flex flex-col h-full w-full overflow-y-auto",
      followEnd: true,
      offsetRow: LINES * 2,
    },
    h(Document),
  ),
  {
    interactionOptions: {
      onKey: () => {
        tokens += 1;
        for (const listener of listeners) listener();
        return true;
      },
    },
  },
);
