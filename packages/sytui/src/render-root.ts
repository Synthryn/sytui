import type { InputInteractionArtifactSnapshot } from "./host/index.ts";
import type * as PublicTypes from "./public-types.ts";
import {
  synchronizeBoundInputFocus,
  validateInputBindings,
  type SytuiInputBinding,
} from "./input-binding.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";

/** Wrap the direct root's output with the application keymap, then validate and focus-sync the explicit input bindings. */
export function createApplicationRenderRoot(
  canonicalRenderRoot: SytuiRenderRoot,
  inputBindings: readonly SytuiInputBinding[],
  configuredKeymap: () => PublicTypes.SytuiCompiledKeymap | null,
  focusedNodeId: () => bigint | null,
  recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void,
): SytuiRenderRoot {
  // The keymap merged into the committed artifacts: an unchanged scene restamps them, so a replaced
  // keymap must publish the whole snapshot once.
  let committedKeymap: PublicTypes.SytuiCompiledKeymap | null | undefined;
  return (root, context) => {
    const renderedOutput = canonicalRenderRoot(root, context);
    const keymap = configuredKeymap();
    let artifacts: InputInteractionArtifactSnapshot | null;
    try {
      artifacts = mergeApplicationKeymap(
        renderedOutput.artifacts ?? null,
        keymap,
        committedKeymap !== undefined && keymap !== committedKeymap,
      );
      validateInputBindings(inputBindings, artifacts);
    } catch (cause: unknown) {
      try {
        renderedOutput.onAbort?.();
      } catch (cleanup: unknown) {
        throw new AggregateError([cause, cleanup], "render root preparation failed", {
          cause: cleanup,
        });
      }
      throw cause;
    }
    return Object.freeze({
      ...renderedOutput,
      ...(artifacts === null ? {} : { artifacts }),
      onCommit: (): void => {
        if (artifacts !== null) committedKeymap = keymap;
        recordArtifacts(artifacts);
        if (artifacts !== null && inputBindings.length > 0) {
          synchronizeBoundInputFocus(inputBindings, artifacts, focusedNodeId());
        }
        renderedOutput.onCommit?.();
      },
    });
  };
}

/** The direct path publishes only press bindings, so every application keymap command is keymap-only. */
function mergeApplicationKeymap(
  artifacts: InputInteractionArtifactSnapshot | null,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
  keymapReplaced: boolean,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null) return null;
  const commands = keymap?.commands ?? [];
  if (commands.length === 0 && !keymapReplaced) return artifacts;
  const { unchanged, ...complete } = artifacts;
  return Object.freeze({
    ...(keymapReplaced || unchanged === undefined ? complete : { ...complete, unchanged }),
    bindings: Object.freeze([...artifacts.bindings, ...commands]),
  });
}
