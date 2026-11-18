import { type CommandDefinition } from "./interaction-shared.ts";
import { type FocusScopeDefinition } from "./interaction-focus.ts";
import { type HitRegion } from "./interaction-pointer.ts";
import { type InteractionTarget } from "./interaction-events.ts";

interface SceneRenderParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

interface SceneRenderCommandTarget {
  /** The command ID registered in the interaction command registry. */
  readonly commandId: string;
  /** The command ID authored in the scene's ActionBinding. */
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: bigint;
}

export interface SceneRenderInteraction {
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly SceneRenderCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
  readonly parents: readonly SceneRenderParent[];
  readonly targets: readonly InteractionTarget[];
}
