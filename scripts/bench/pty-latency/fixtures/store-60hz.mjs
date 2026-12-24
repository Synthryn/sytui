// 100 rows subscribed to one store that ticks at 60 Hz, six ticks per key press; each tick changes
// one row, so renders above one per tick are waste.
import { createElement as h, useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

const values = Array.from({ length: 100 }, () => 0);
let ticks = 0;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function Row({ index }) {
  const value = useSyncExternalStore(subscribe, () => values[index]);
  return h("text", null, `row ${index}: ${value}`);
}

function tick(left) {
  values[ticks++ % values.length] += 1;
  for (const listener of listeners) listener();
  if (left > 1) setTimeout(tick, 16, left - 1);
}

const rows = values.map((_, index) => h(Row, { key: index, index }));
await run(h("view", { className: "flex-col" }, h("text", null, "store: ready"), ...rows), {
  interactionOptions: {
    onKey: () => {
      tick(6);
      return true;
    },
  },
});
