// Each key press starts a colour transition: React commits once and the engine draws the frames.
import { createElement as h, useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

let on = false;
const listeners = new Set();
const subscribe = (listener) => (listeners.add(listener), () => listeners.delete(listener));

function App() {
  const lit = useSyncExternalStore(subscribe, () => on);
  return h(
    "text",
    { className: `transition-colors duration-150 ${lit ? "text-success" : "text-danger"}` },
    `transition: ${lit ? "on" : "off"}`,
  );
}

await run(h(App), {
  interactionOptions: {
    onKey: () => {
      on = !on;
      for (const listener of listeners) listener();
      return true;
    },
  },
});
