import { announcedAlready } from "./core/accessibility.ts";
import { hoverChain } from "./direct-style-states.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeGeometryPlacement,
} from "./host/index.ts";
import { observeAcceptedRenderPublication } from "./host/render-publication-control.ts";
import { attachLinearFields } from "./linear-output.ts";
import type { DirectFrameHost } from "./host-source.ts";
import type { SytuiAppOptions, SytuiFrameAccessibility, SytuiFrameNode } from "./facade-types.ts";

/** The border box in device pixels from the top left of the surface. */
function pixelRect({ rect, pixelBox }: NativeGeometryPlacement): SytuiFrameNode["pixelRect"] {
  if (pixelBox === undefined) return null;
  const { left, top, width, height, cellWidth, cellHeight } = pixelBox;
  const x = rect.column * cellWidth + left;
  const y = rect.row * cellHeight + top;
  return Object.freeze({ x, y, width, height });
}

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
  pixelLayout: boolean,
): SytuiFrameAccessibility {
  const { accessibility } = artifacts;
  const published = new Map(accessibility.nodes.map((node) => [node.id, node]));
  const hover = hoverChain(hovered, artifacts);
  const focusedNodeId = accessibility.focusedNodeId;
  const nodes: SytuiFrameNode[] = [];
  const rects = new Map<string, NonNullable<SytuiFrameNode["bounds"]>>();
  for (const placement of commit.geometry?.placements ?? []) {
    const visible =
      placement.visible && placement.clippedRect !== null
        ? Object.freeze({ ...placement.clippedRect })
        : null;
    if (visible !== null && published.has(placement.node)) rects.set(placement.node, visible);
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
        bounds: visible,
        rect: Object.freeze({ ...placement.rect }),
        contentRect: Object.freeze({ ...placement.contentRect }),
        // In cell layout the pixels of a box only say where the pointer meets it.
        pixelRect: pixelLayout ? pixelRect(placement) : null,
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
    accessibility: withBounds(accessibility, rects),
    nodes: Object.freeze(nodes),
  });
}

/** `snapshot` with the visible cells of every node the commit placed; itself when none was. */
function withBounds(
  snapshot: InputInteractionArtifactSnapshot["accessibility"],
  rects: ReadonlyMap<string, NonNullable<SytuiFrameNode["bounds"]>>,
): InputInteractionArtifactSnapshot["accessibility"] {
  if (rects.size === 0) return snapshot;
  return Object.freeze({
    ...snapshot,
    nodes: Object.freeze(
      snapshot.nodes.map((node) => {
        const rect = rects.get(node.id);
        if (rect === undefined) return node;
        const bounds = Object.freeze({ ...rect, coordinateSpace: "surface-cells" as const });
        return Object.freeze({ ...node, bounds });
      }),
    ),
  });
}

/**
 * The accepted-commit hook that delivers each frame to `observer`, after `accepted` (the app's own
 * handling of the commit). Without an observer there is no hook, so an unobserved app does no work.
 *
 * A publication can change the accessibility snapshot without an applied commit after it: a press
 * that focuses a control which paints no differently, or a publication adopted after the commit
 * that painted it already delivered (a re-enabled button would stay disabled). `interaction` is
 * watched for those: when an accepted render leaves a snapshot the observer has not seen, the last
 * commit's geometry is delivered again with it.
 */
export function frameObservation(
  observer: SytuiAppOptions["onFrameAccessibility"],
  direct: Pick<DirectFrameHost, "styleNodes" | "testIdOf"> &
    Partial<Pick<DirectFrameHost, "events">>,
  artifacts: () => InputInteractionArtifactSnapshot | null | undefined,
  accepted: (commit: NativeAppliedCommit | null) => void,
  interaction?: object,
  pixelLayout = false,
): { readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void } {
  if (observer === undefined) return {};
  attachLinearFields(observer, direct.events?.fields);
  let last: NativeAppliedCommit | null = null;
  let delivered: InputInteractionArtifactSnapshot["accessibility"] | undefined;
  const deliver = (commit: NativeAppliedCommit, onlyIfNew: boolean): void => {
    const current = artifacts();
    if (current === null || current === undefined) return;
    const repeated = current.accessibility === delivered;
    if (onlyIfNew && repeated) return;
    delivered = current.accessibility;
    // A frame painted without a new publication has nothing left to announce.
    const told = repeated
      ? { ...current, accessibility: announcedAlready(current.accessibility) }
      : current;
    try {
      const { hovered } = direct.styleNodes();
      observer(frameAccessibility(told, commit, hovered, direct.testIdOf, pixelLayout));
    } catch {
      // An observer's exception must not take the application down.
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
