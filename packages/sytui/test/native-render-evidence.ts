import type { SytuiRenderOutput } from "../src/facade-types.ts";

export function requireNativeFrameId(output: SytuiRenderOutput): string {
  if (!output.nativeOnly) throw new Error("expected a native-only render output");
  return output.nativeFrameId;
}
