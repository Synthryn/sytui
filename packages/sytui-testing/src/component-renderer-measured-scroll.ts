import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeGeometryTarget,
} from "@sytui/host-node";
import type { UIElement } from "@sytui/jsx";
import type { NativeSurfaceAdmission } from "@sytui/jsx/_internal/semantic-projection";

import { resolveElementTree, type ComponentLayoutProbe } from "./component-renderer-commit.ts";
import type { ComponentTestSource, ComponentTestViewport } from "./component-renderer-types.ts";

export interface ComponentTestMeasuredScroll {
  readonly commit: NativeAppliedCommit;
  readonly target: NativeGeometryTarget;
}

export type ComponentTestMeasuredScrollLookup = (
  publicNodeId: string,
) => ComponentTestMeasuredScroll | null;

export class MeasuredScrollContext {
  #commit: NativeAppliedCommit | null = null;
  #artifacts: InputInteractionArtifactSnapshot | null = null;
  readonly #isCurrent: (viewport: ComponentTestViewport) => boolean;
  readonly #admission: () => NativeSurfaceAdmission | undefined;
  readonly #layout: () => ComponentLayoutProbe;

  constructor(
    isCurrent: (viewport: ComponentTestViewport) => boolean,
    admission: () => NativeSurfaceAdmission | undefined,
    layout: () => ComponentLayoutProbe,
  ) {
    this.#isCurrent = isCurrent;
    this.#admission = admission;
    this.#layout = layout;
  }

  record(commit: NativeAppliedCommit, artifacts: InputInteractionArtifactSnapshot): void {
    this.#commit = commit;
    this.#artifacts = artifacts;
  }

  render<State>(
    source: ComponentTestSource<State> | null,
    element: UIElement | null,
    viewport: ComponentTestViewport,
  ): UIElement {
    if (source === null) {
      if (element === null) throw new Error("component test root is missing");
      return resolveElementTree(element, viewport, this.#admission(), this.#layout());
    }
    const context = Object.freeze({
      viewport,
      measuredScrollFor: this.forViewport(viewport),
    });
    // Inputs inside viewport elements (such as an embedded native source) exist only once the
    // tree is resolved; resolve before input discovery, as the application render root does.
    return resolveElementTree(
      source.render(source.getSnapshot(), context),
      viewport,
      this.#admission(),
      this.#layout(),
    );
  }

  forViewport(viewport: ComponentTestViewport): ComponentTestMeasuredScrollLookup {
    const commit = this.#commit;
    const artifacts = this.#artifacts;
    return componentTestMeasuredScrollFor(
      commit,
      artifacts,
      viewport,
      () => this.#isCurrent(viewport) && this.#commit === commit && this.#artifacts === artifacts,
    );
  }
}

interface MeasuredScrollIndex {
  readonly commit: NativeAppliedCommit;
  readonly targets: ReadonlyMap<string, ComponentTestMeasuredScroll>;
}

export function componentTestMeasuredScrollFor(
  commit: NativeAppliedCommit | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  viewport: ComponentTestViewport,
  isCurrent: () => boolean,
): ComponentTestMeasuredScrollLookup {
  const index = measuredScrollIndex(commit);
  if (
    index === null ||
    artifacts === null ||
    artifacts.sessionGeneration !== index.commit.sessionGeneration ||
    artifacts.sceneRevision !== index.commit.sceneRevision ||
    viewport.columns !== index.commit.columns ||
    viewport.rows !== index.commit.rows
  ) {
    return () => null;
  }
  const publicTargetIds = new Set(artifacts.targets.map((target) => target.nodeId.toString(10)));
  return (publicNodeId) => {
    if (!isCurrent() || !publicTargetIds.has(publicNodeId)) return null;
    return index.targets.get(publicNodeId) ?? null;
  };
}

function measuredScrollIndex(commit: NativeAppliedCommit | null): MeasuredScrollIndex | null {
  const geometry = commit?.geometry;
  const witness = geometry?.witness;
  if (
    commit === null ||
    geometry === undefined ||
    witness === undefined ||
    !Number.isSafeInteger(commit.columns) ||
    commit.columns <= 0 ||
    !Number.isSafeInteger(commit.rows) ||
    commit.rows <= 0 ||
    witness.transaction !== commit.transaction ||
    witness.sessionGeneration !== commit.sessionGeneration ||
    witness.sceneRevision !== commit.sceneRevision ||
    witness.rootEpoch !== commit.rootEpoch ||
    witness.columns !== commit.columns ||
    witness.rows !== commit.rows
  ) {
    return null;
  }

  const targets = new Map<string, ComponentTestMeasuredScroll>();
  const duplicateNodes = new Set<string>();
  for (const placement of geometry.placements) {
    if (duplicateNodes.has(placement.node)) continue;
    if (targets.has(placement.node)) {
      targets.delete(placement.node);
      duplicateNodes.add(placement.node);
      continue;
    }
    const target: NativeGeometryTarget = Object.freeze({
      node: placement.node,
      generation: placement.generation,
      nativeNode: placement.nativeNode,
    });
    targets.set(placement.node, Object.freeze({ commit, target }));
  }
  return Object.freeze({ commit, targets });
}
