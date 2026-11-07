import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Fixture metadata is consumed only by test launchers, never by shipped code. */
export function privateRuntimeTestEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const root = environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
  if (root === undefined || root === "") return environment;
  const parent = dirname(root);
  mkdirSync(join(parent, ".sytui"), { mode: 0o700, recursive: true });
  return { ...environment, TMPDIR: parent, HOME: parent };
}
