import { createNativeInteractionRouteBridge } from "./host/native-interaction-bridge.ts";
import type {
  InputInteractionHost,
  InputInteractionArtifactSnapshot,
  NativeInteractionRouteBridge,
} from "./host/index.ts";

export function createNativeFacadeRouteBridge(
  interaction: InputInteractionHost | undefined,
  routeGeneration: string | undefined,
  fallbackArtifacts?: InputInteractionArtifactSnapshot,
): NativeInteractionRouteBridge | null {
  if (interaction === undefined) return null;
  const artifacts = interaction.artifacts ?? fallbackArtifacts ?? null;
  if (artifacts === null) {
    throw new Error("native facade interaction host has no committed artifacts");
  }
  return createNativeInteractionRouteBridge({
    interaction,
    sessionGeneration: artifacts.sessionGeneration,
    ...(routeGeneration === undefined ? {} : { routeGeneration }),
  });
}
