import type { InputInteractionHost } from "@sytui/host-node";
import { synchronizeBoundInputFocus, type SytuiInputBinding } from "./input-binding.ts";
import type { SytuiInputInteractionArtifactSnapshot } from "./input-link.ts";

/**
 * Mirrors the host's committed focus into bound input controllers after every
 * admitted input or focus operation, so a controller reads the focused target
 * without waiting for another render commit. Render commits keep calling the
 * same synchronizer.
 */
export function mirrorBoundInputFocusAfterInput(
  interaction: InputInteractionHost,
  bindings: () => readonly SytuiInputBinding[],
  artifacts: () => SytuiInputInteractionArtifactSnapshot | null,
): void {
  const mirror = (): void => {
    const current = bindings();
    const snapshot = artifacts();
    if (current.length === 0 || snapshot === null) return;
    synchronizeBoundInputFocus(current, snapshot, interaction.snapshot.focusedNodeId);
  };
  const after = <Result>(result: Result): Result => {
    mirror();
    return result;
  };
  const dispatch = interaction.dispatch.bind(interaction);
  const dispatchAsync = interaction.dispatchAsync.bind(interaction);
  const dispatchBatch = interaction.dispatchBatch.bind(interaction);
  const dispatchBatchAsync = interaction.dispatchBatchAsync.bind(interaction);
  const focusNode = interaction.focusNode.bind(interaction);
  const requestFocus = interaction.requestFocus.bind(interaction);
  interaction.dispatch = (event) => after(dispatch(event));
  interaction.dispatchAsync = async (event) => after(await dispatchAsync(event));
  interaction.dispatchBatch = (events) => after(dispatchBatch(events));
  interaction.dispatchBatchAsync = async (events) => after(await dispatchBatchAsync(events));
  interaction.focusNode = (nodeId) => after(focusNode(nodeId));
  interaction.requestFocus = (nodeId) => after(requestFocus(nodeId));
}
