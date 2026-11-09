import type { SytuiAdvancedAppOptions } from "../facade-types.ts";
import type { FrameProfiler } from "./profiler.ts";

/**
 * Arms the native completion receipts on the session the app will use, so each profiled frame
 * carries the native stages. A factory is wrapped, because the session exists only once it runs.
 */
export function profileNativeSession(
  advanced: SytuiAdvancedAppOptions | undefined,
  profiler: FrameProfiler | undefined,
): SytuiAdvancedAppOptions | undefined {
  const injection = advanced?.nativeSession;
  if (profiler === undefined || injection === undefined) return advanced;
  if (typeof injection !== "function") {
    profiler.attachSession(injection);
    return advanced;
  }
  return {
    ...advanced,
    nativeSession: () => {
      const session = injection();
      profiler.attachSession(session);
      return session;
    },
  };
}
