import { incrementalIndex } from "../runtime/incremental-index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";

type AccessibilityNode = InputInteractionArtifactSnapshot["accessibility"]["nodes"][number];

/** The accessibility nodes of a snapshot by their ids: each frame and each event asks for one. */
export const accessibilityByNode = incrementalIndex(
  (node: AccessibilityNode) => node.id,
  (node) => node,
  true,
);
