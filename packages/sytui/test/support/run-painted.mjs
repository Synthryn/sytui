import { run } from "@synthryn/sytui";

/**
 * Runs `element` and resolves once its first frame is written: `whenIdle` alone is also true before
 * it. The caller's own escape codes reach the terminal.
 */
export async function runPainted(element, options = {}) {
  let commit;
  const committed = new Promise((resolve) => (commit = resolve));
  const handle = run(element, {
    ...options,
    advanced: { ...options.advanced, externalOutputMode: "passthrough" },
    onCommitted: () => commit(),
  });
  await committed;
  await handle.whenIdle();
  return handle;
}
