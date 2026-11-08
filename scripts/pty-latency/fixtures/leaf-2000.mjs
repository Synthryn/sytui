// 2,000-node tree whose one counter leaf changes on every keypress; quit with Ctrl-C.
import { createElement as h, useSyncExternalStore } from "react";
import { Stack, Text } from "@sytui/react";
import { run } from "sytui";

const LEAVES = 2000;
let count = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Counter() {
  const value = useSyncExternalStore(subscribe, () => count);
  return h(Text, { text: `keys: ${value}`, tone: "success" });
}

const rows = Array.from({ length: LEAVES }, (_, index) =>
  h(Text, { key: index, text: `leaf ${index}` }),
);
run(h(Stack, null, h(Counter), ...rows), {
  interactionOptions: {
    onKey: () => {
      count += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
