import {
  type CommandDefinition,
  type FocusScopeDefinition,
  type HitRegion,
  type InteractionTarget,
} from "./interaction.ts";

export interface SceneRenderParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

export interface SceneRenderCommandTarget {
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
