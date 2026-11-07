import {
  resolveStyleEnvironment,
  type StyleEnvironment,
  type StyleStateSnapshot,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  createComponentReconciler,
  type ComponentReconciler,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  type UIElement,
  type UIViewport,
} from "@sytui/jsx";

import { createNativeSession } from "./native-loader.ts";
import { disposeNativeSessionWithRetry } from "./native-session-dispose.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";

const NATIVE_PROBE_HOST_SESSION = 1n;
const MAX_PROBE_DRAIN = 128;
const PROBE_OUTPUT_CHUNK = 65_536;

/** Presentation inputs that can change layout: the theme's utilities and the style environment. */
export interface NativeLayoutProbeStyle {
  readonly theme?: StyleTheme | undefined;
  readonly styleEnvironment?: StyleEnvironment | undefined;
  readonly styleState?: StyleStateSnapshot | undefined;
  readonly unicodeProfile?: UnicodeProfileId | undefined;
}

/**
 * Which tree a measurement asks about. Settling measures a viewport tree and the same tree with
 * each factory's output swapped for an empty box; each role keeps its own reconciler and native
 * session, so a repeated tree of one role diffs against its predecessor, not the other role's.
 */
export type NativeLayoutProbeRole = "content" | "box";

interface ProbeLane {
  readonly reconciler: ComponentReconciler;
  readonly session: NativeSessionHandle;
  revision: bigint;
  reconcilerDisposed: boolean;
}

/**
 * Asks the Rust layout solver where it places the elements of a resolved tree.
 *
 * The probe commits the tree to its own headless native sessions, which share no state with the
 * presenting session, and reads each element's placed content width from the applied geometry.
 * It exists so TypeScript never estimates layout: widths come from the same solver that paints.
 */
export class NativeLayoutProbe {
  readonly #lanes = new Map<NativeLayoutProbeRole, ProbeLane>();
  #disposed = false;

  /** Placed content width, in cells, of each of `targets` inside `tree`; unplaced elements are absent. */
  measure(
    tree: UIElement,
    targets: readonly UIElement[],
    viewport: UIViewport,
    style: NativeLayoutProbeStyle = {},
    role: NativeLayoutProbeRole = "content",
  ): ReadonlyMap<UIElement, number> {
    if (this.#disposed) throw new Error("native layout probe is disposed");
    const lane = this.#lane(role);
    const projected = lowerSemanticTreeWithMetadata(tree, {
      baseRevision: lane.revision === 0n ? null : lane.revision,
      revision: lane.revision + 1n,
      sessionGeneration: 1n,
      viewport,
      theme: style.theme,
      styleEnvironment: style.styleEnvironment,
      ...(style.styleState === undefined ? {} : { styleState: style.styleState }),
    });
    // A tree that does not lower is reported by the real render; measuring it adds nothing.
    if (!projected.ok) return new Map();
    const environment = resolveStyleEnvironment(style.styleEnvironment, style.theme?.colorDepth);
    if (!environment.ok) return new Map();
    const reconciled = lane.reconciler.reconcile(
      projectNativeTree(projected.value.nativeRoot, style.theme, style.styleEnvironment, viewport),
    );
    const session = lane.session;
    const commit = session.commitWithContext;
    if (commit === undefined || session.waitForCommit === undefined) {
      throw new Error("native layout probe requires contextual synchronous native commits");
    }
    const revision = String(lane.revision + 1n);
    const acknowledgement = commit.call(session, new Uint8Array(reconciled.encoded), {
      sessionGeneration: "1",
      sceneRevision: revision,
      rootEpoch: revision,
      columns: viewport.columns,
      rows: viewport.rows,
      colorDepth: environment.value.colorDepth,
      noColor: environment.value.noColor,
      reducedMotion: environment.value.reducedMotion,
      ...(style.unicodeProfile === undefined ? {} : { unicodeProfile: style.unicodeProfile }),
    });
    if (!session.waitForCommit(acknowledgement.transaction)) {
      throw new Error("native layout probe commit did not complete");
    }
    const applied = session
      .drainEvents(MAX_PROBE_DRAIN)
      .find((event) => event.transaction === acknowledgement.transaction)?.applied;
    while (session.pendingOutput() > 0) {
      if (session.drainOutput(PROBE_OUTPUT_CHUNK).byteLength === 0) {
        throw new Error("native layout probe output did not produce a bounded write receipt");
      }
    }
    if (applied?.geometry === undefined) {
      throw new Error("native layout probe commit produced no geometry");
    }
    lane.revision += 1n;
    const widths = new Map<string, number>();
    for (const placement of applied.geometry.placements) {
      widths.set(placement.nativeNode, placement.contentRect.width);
    }
    const placed = new Map<UIElement, number>();
    for (const target of targets) {
      const identity = projected.value.hostIdentities.get(target);
      const handle = identity === undefined ? undefined : reconciled.handles.get(identity);
      const width = handle === undefined ? undefined : widths.get(handle.node.toString(10));
      if (width !== undefined) placed.set(target, width);
    }
    return placed;
  }

  /**
   * Disposes every lane. A lane whose native session fails to quiesce stays registered, so a later
   * `dispose()` retries it; Rust `Drop` only cancels the worker and is no substitute.
   */
  dispose(): void {
    this.#disposed = true;
    const failures: unknown[] = [];
    for (const [role, lane] of this.#lanes) {
      try {
        if (!lane.reconcilerDisposed) {
          lane.reconcilerDisposed = true;
          lane.reconciler.dispose();
        }
      } catch (cause: unknown) {
        failures.push(cause);
      }
      try {
        disposeNativeSessionWithRetry(lane.session);
        this.#lanes.delete(role);
      } catch (cause: unknown) {
        failures.push(cause);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "native layout probe disposal failed");
  }

  #lane(role: NativeLayoutProbeRole): ProbeLane {
    let lane = this.#lanes.get(role);
    if (lane === undefined) {
      lane = {
        reconciler: createComponentReconciler({ session: NATIVE_PROBE_HOST_SESSION }),
        session: createNativeSession({ headless: true }),
        revision: 0n,
        reconcilerDisposed: false,
      };
      this.#lanes.set(role, lane);
    }
    return lane;
  }
}
