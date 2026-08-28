/** Shared Vitest defaults for standalone SyTUI package tests. */
import { sytuiVitestTestDefaults as workspaceVitestTestDefaults } from "../vitest.base.ts";

export {
  SYTUI_VITEST_DEFAULT_WORKERS,
  SYTUI_VITEST_MAX_WORKERS,
  SYTUI_VITEST_MAX_WORKERS_ENV,
} from "../vitest.base.ts";

export function sytuiVitestTestDefaults(include = ["test/**/*.test.ts"]): {
  include: string[];
  maxWorkers: number;
  restoreMocks: boolean;
  unstubEnvs: boolean;
  unstubGlobals: boolean;
} {
  return workspaceVitestTestDefaults(include);
}
