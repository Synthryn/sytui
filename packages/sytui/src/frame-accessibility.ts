import { hoverChain } from "./direct-style-states.ts";
import type { InputInteractionArtifactSnapshot, NativeAppliedCommit } from "./host/index.ts";
import { observeAcceptedRenderPublication } from "./host/render-publication-control.ts";
import type { DirectFrameHost } from "./host-source.ts";
import type { SytuiAppOptions, SytuiFrameAccessibility, SytuiFrameNode } from "./facade-types.ts";

/**
 * The frame an `onFrameAccessibility` observer receives: the committed artifacts' accessibility
 * snapshot, plus every placed element with a `data-testid`, its visible cells taken from the
 * commit's native geometry. Only runs when an observer is installed.
 */
function frameAccessibility(
  artifacts: InputInteractionArtifactSnapshot,
  commit: NativeAppliedCommit,
  hovered: bigint | null,
  testIdOf: (node: bigint) => string | undefined,
): SytuiFrameAccessibility {
  const { accessibility } = artifacts;
  const published = new Map(accessibility.nodes.map((node) => [node.id, node]));
  const hover = hoverChain(hovered, artifacts);
  const focusedNodeId = accessibility.focusedNodeId;
  const nodes: SytuiFrameNode[] = [];
  for (const placement of commit.geometry?.placements ?? []) {
    const testId = testIdOf(BigInt(placement.node));
    if (testId === undefined) continue;
    const node = published.get(placement.node);
    nodes.push(
      Object.freeze({
        id: placement.node,
        testId,
        role: node?.role ?? null,
        name: node?.name ?? null,
        state: node?.state ?? null,
        bounds:
          placement.visible && placement.clippedRect !== null
            ? Object.freeze({ ...placement.clippedRect })
            : null,
        focused: focusedNodeId === placement.node,
        hovered: hover.has(placement.node),
      }),
    );
  }
  return Object.freeze({
    revision: artifacts.sceneRevision,
    columns: commit.columns,
    rows: commit.rows,
    focusedNodeId,
    hoveredNodeId: hovered?.toString(10) ?? null,
    accessibility,
    nodes: Object.freeze(nodes),
  });
}

/**
 * The accepted-commit hook that delivers each frame to `observer`, after `accepted` (the app's own
 * handling of the commit). Without an observer there is no hook, so an unobserved app does no work.
 * An observer's exception is dropped: it must not take the application down.
 *
 * A publication can change the accessibility snapshot without an applied commit after it: a press
 * that focuses a control which paints no differently, or a publication adopted after the commit
 * that painted it already delivered (a re-enabled button would stay disabled). `interaction` is
 * watched for those: when an accepted render leaves a snapshot the observer has not seen, the last
 * commit's geometry is delivered again with it.
 */
export function frameObservation(
  observer: SytuiAppOptions["onFrameAccessibility"],
  direct: Pick<DirectFrameHost, "styleNodes" | "testIdOf">,
  artifacts: () => InputInteractionArtifactSnapshot | null | undefined,
  accepted: (commit: NativeAppliedCommit | null) => void,
  interaction?: object,
): { readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void } {
  if (observer === undefined) return {};
  let last: NativeAppliedCommit | null = null;
  let delivered: InputInteractionArtifactSnapshot["accessibility"] | undefined;
  const deliver = (commit: NativeAppliedCommit, onlyIfNew: boolean): void => {
    const current = artifacts();
    if (current === null || current === undefined) return;
    if (onlyIfNew && current.accessibility === delivered) return;
    delivered = current.accessibility;
    try {
      observer(frameAccessibility(current, commit, direct.styleNodes().hovered, direct.testIdOf));
    } catch {
      // See above.
    }
  };
  if (interaction !== undefined) {
    // Queued behind the applied commit's own delivery, so a publication it carried is not repeated.
    observeAcceptedRenderPublication(interaction, () =>
      queueMicrotask(() => {
        if (last !== null) deliver(last, true);
      }),
    );
  }
  return {
    onAcceptedAppliedCommit: (commit) => {
      accepted(commit);
      if (commit === null) return;
      last = commit;
      // The host adopts this commit's publication only after the callback returns; read it then.
      queueMicrotask(() => deliver(commit, false));
    },
  };
}
