import type { SytuiConfig } from "./types.ts";

export type * from "./types.ts";

/** Type-check a `sytui.config.*` default export; returns its argument unchanged. */
export function defineConfig(config: SytuiConfig): SytuiConfig {
  return config;
}
