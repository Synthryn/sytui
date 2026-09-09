import {
  DEFAULT_TERMINAL_DIMENSIONS,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import { resolveViewportTree } from "@sytui/jsx";
import type * as PublicTypes from "./public-types.ts";
import { synchronizeBoundInputFocus, validateInputBindings } from "./input-binding.ts";
import type { SytuiInputAttachmentManager } from "./input-attachment.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";

export function createApplicationRenderRoot(
  canonicalRenderRoot: SytuiRenderRoot,
  inputAttachmentManager: SytuiInputAttachmentManager,
  configuredKeymap: PublicTypes.SytuiCompiledKeymap | null,
  focusedNodeId: () => bigint | null,
  previousArtifacts: () => InputInteractionArtifactSnapshot | null,
  recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void,
): SytuiRenderRoot {
  return (root, context) => {
    const liveRoot = resolveViewportTree(root, {
      viewport: context.interaction.viewport ?? DEFAULT_TERMINAL_DIMENSIONS,
    });
    const attachedRoot = inputAttachmentManager.discover(liveRoot);
    const renderedOutput = canonicalRenderRoot(attachedRoot, context);
    const artifacts = retainNativeHitRegions(
      mergeApplicationKeymap(renderedOutput.artifacts ?? null, configuredKeymap),
      previousArtifacts(),
    );
    const inputBindings = inputAttachmentManager.bindings();
    validateInputBindings(inputBindings, artifacts);
    return Object.freeze({
      ...renderedOutput,
      ...(artifacts === null ? {} : { artifacts }),
      onCommit: (): void => {
        recordArtifacts(artifacts);
        if (artifacts !== null && inputBindings.length > 0) {
          synchronizeBoundInputFocus(inputBindings, artifacts, focusedNodeId());
        }
        renderedOutput.onCommit?.();
      },
    });
  };
}

function retainNativeHitRegions(
  artifacts: InputInteractionArtifactSnapshot | null,
  previous: InputInteractionArtifactSnapshot | null,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null || previous === null || artifacts.hitRegions.length > 0) return artifacts;
  if (previous.hitRegions.length === 0) return artifacts;
  // A responsive render can introduce controls that are absent from the last
  // native frame; retaining that frame would make those controls unreachable.
  if (!sameTargetIds(artifacts, previous)) return artifacts;
  const targetIds = new Set(artifacts.targets.map((target) => target.nodeId.toString(10)));
  const hitRegions = previous.hitRegions.filter(
    (region) =>
      targetIds.has(region.targetId.toString(10)) && targetIds.has(region.ownerId.toString(10)),
  );
  if (hitRegions.length === 0) return artifacts;
  return Object.freeze({ ...artifacts, hitRegions: Object.freeze(hitRegions) });
}

function sameTargetIds(
  left: InputInteractionArtifactSnapshot,
  right: InputInteractionArtifactSnapshot,
): boolean {
  if (left.targets.length !== right.targets.length) return false;
  const rightIds = new Set(right.targets.map((target) => target.nodeId.toString(10)));
  return left.targets.every((target) => rightIds.has(target.nodeId.toString(10)));
}

function mergeApplicationKeymap(
  artifacts: InputInteractionArtifactSnapshot | null,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null || keymap === null || keymap.commands.length === 0) return artifacts;
  return Object.freeze({
    ...artifacts,
    bindings: Object.freeze([...keymap.commands, ...artifacts.bindings]),
  });
}
