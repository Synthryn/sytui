// The Counter with proportional text holding a tab and the symbols U+2318 and U+2304, which the
// bundled sans face does not carry: its memory budget fails if drawing them loads large fallback fonts.
import { createElement as h, useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

let count = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Counter() {
  const value = useSyncExternalStore(subscribe, () => count);
  return h("div", { className: "font-sans whitespace-pre" }, `count:\t${value} \u2318\u2304`);
}

run(h(Counter), {
  interactionOptions: {
    onKey: () => {
      count += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
