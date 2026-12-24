import { writeSync } from "node:fs";
import process from "node:process";
import { createElement as h } from "react";

import { createNativeSession } from "../dist/host/index.js";
import { createDirectRoot } from "../dist/react/index.js";
import { until } from "./support/until.mjs";

// Two frames are held for presentation and a write is queued behind the second. The host decides
// on the second frame only once the first has settled, as the app's output queue does.
let node = 1n;
let transaction = 1n;
const root = createDirectRoot({
  nodeAllocator: { next: () => ({ session: 1n, node: node++, generation: 1n }) },
  transactionAllocator: { allocate: () => transaction++ },
  onError: (error) => {
    throw error;
  },
});
const { columns, rows } = process.stdout;
const session = createNativeSession({ headless: false });
session.deferPresentation();
let revision = 0;
function commit(text) {
  root.render(h("view", null, h("text", null, text)));
  revision += 1;
  return session.commitWithContext(root.take().encoded, {
    sessionGeneration: "1",
    sceneRevision: String(revision),
    rootEpoch: "1",
    profile: { kind: "plain" },
    columns,
    rows,
  }).transaction;
}
async function present(prepared) {
  await until(new AbortController().signal, () => session.waitForCommit(prepared));
  session.drainEvents(1);
  await session.presentCommit(prepared, false);
}
const first = commit("frame-one");
const second = commit("frame-two");
const write = session.writeTerminalSequence(new TextEncoder().encode("\u001b]2;after-two\u0007"));
await present(first);
writeSync(1, "SYTUI_FIRST_SETTLED\n");
await present(second);
await write;
session.close();
writeSync(1, "SYTUI_ORDER_EXIT:closed\n");
