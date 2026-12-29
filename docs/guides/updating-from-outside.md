# Updating the screen from outside React

A socket, a timer or a child process changes data that the screen shows. Keep the data in a store
outside React and read it with `useSyncExternalStore`: only the components that read it render again.

```tsx
import { useSyncExternalStore } from "react";
import { run } from "@synthryn/sytui";

let count = 0;
const listeners = new Set<() => void>();
const store = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => count,
};

function Jobs() {
  return (
    <span>{`jobs finished: ${useSyncExternalStore(store.subscribe, store.getSnapshot)}`}</span>
  );
}

const handle = run(<Jobs />);
const timer = setInterval(() => {
  count += 1;
  for (const listener of listeners) listener();
}, 1000);
await handle.waitUntilExit();
clearInterval(timer);
```

The store is yours: stop its sources after the app closes, or they keep the process alive.

`handle.rerender(element)` replaces the whole tree from outside. Components that stay mounted keep
their state, but the whole tree renders again, so use it for small trees.

To wait until what you changed is on screen, `await handle.whenIdle()`.
