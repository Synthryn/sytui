import { run } from "@synthryn/sytui";

/** Runs `element` and resolves once its first frame is written: `whenIdle` alone is also true before it. */
export async function runPainted(element) {
  let commit;
  const committed = new Promise((resolve) => (commit = resolve));
  const handle = run(element, { onCommitted: () => commit() });
  await committed;
  await handle.whenIdle();
  return handle;
}
