// Reference Counter through the bundled `@synthryn/sytui` entry: cold start, idle CPU and RSS.
import { createElement as h, useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

let count = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Counter() {
  const value = useSyncExternalStore(subscribe, () => count);
  return h("text", null, `count: ${value}`);
}

await run(h(Counter), {
  interactionOptions: {
    onKey: () => {
      count += 1;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
