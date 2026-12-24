// 2,000-node tree whose one counter leaf changes on every keypress; quit with Ctrl-C.
import { createElement as h, useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

const LEAVES = 2000;
let count = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Counter() {
  const value = useSyncExternalStore(subscribe, () => count);
  return h("text", { className: "text-success" }, `keys: ${value}`);
}

const rows = Array.from({ length: LEAVES }, (_, index) =>
  h("text", { key: index }, `leaf ${index}`),
);
await run(h("view", { className: "flex-col" }, h(Counter), ...rows), {
  interactionOptions: {
    onKey: () => {
      count += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
