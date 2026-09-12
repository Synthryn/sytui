import { ProcessView } from "../process-view.ts";
import { TerminalSurface } from "../terminal-surface.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { PROCESS_VIEW_PROPS, TERMINAL_SURFACE_PROPS } from "./surface-props.ts";

export function surfaceDefinitions(states: readonly string[]): readonly CatalogueDefinition[] {
  return [
    component(
      ProcessView,
      "ProcessView",
      "content",
      PROCESS_VIEW_PROPS,
      states,
      {
        status: "idle",
        columns: 80,
      },
      {
        status: "idle",
        columns: 80,
      },
    ),
    component(
      TerminalSurface,
      "TerminalSurface",
      "content",
      TERMINAL_SURFACE_PROPS,
      states,
      {
        state: "closed",
        columns: 80,
        rows: 24,
      },
      {
        state: "closed",
        columns: 80,
        rows: 24,
      },
    ),
  ];
}
