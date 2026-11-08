import {
  HostIdentityReconciler,
  type HostIdentityOptions,
  type MutationTransactionAllocator,
  type NodeAllocator,
  type SemanticArtifacts,
  type SemanticProjection,
  type SliceMutation,
  type UIElement,
  type UIViewport,
} from "@sytui/jsx";
import { CATALOGUE_HOST } from "../catalogue.ts";
import type { DirectInstance, LegacyUsage } from "../direct/contract.ts";
import type { ReactActionResolver } from "../host-actions.ts";
import { hostNodeToElement } from "../renderer.ts";
import { artifactsKey, remapArtifacts } from "./artifacts.ts";
import type { BridgeMountContext, BridgeMountResult, BridgeMounter } from "./contract.ts";
import { HostShadow } from "./shadow.ts";

/** What the host's legacy pipeline made of one bridge element. */
export interface BridgeLowering {
  /** The semantic projection of the element, for its scene-id to host-identity map. */
  readonly projection: SemanticProjection;
  /** Interaction and accessibility artifacts of that scene, ids still scene-local. */
  readonly artifacts: SemanticArtifacts;
  /** The tree to reconcile (the projection's `nativeRoot` after native admission and glyph projection). */
  readonly nativeRoot: UIElement;
}

export interface BridgeLowerRequest {
  readonly wrapper: DirectInstance;
  readonly viewport: UIViewport;
  /** Scene id of the focused node when it lives in this subtree, else null. */
  readonly focusedNodeId: bigint | null;
  /** Scene revision pair of this wrapper's previous lowering (null = first). */
  readonly baseRevision: bigint | null;
  readonly revision: bigint;
}

/** Runs the host's semantic lowering with its theme, style environment and style state. Throws on failure. */
export type BridgeLower = (element: UIElement, request: BridgeLowerRequest) => BridgeLowering;

export interface BridgeMounterOptions {
  /** The direct root's allocator: wrapper and subtree nodes share one id space. */
  readonly nodeAllocator: NodeAllocator;
  readonly transactionAllocator?: MutationTransactionAllocator;
  /** Registers catalogue actions (`useAction` command ids) with the host. */
  readonly resolveAction: ReactActionResolver;
  readonly lower: BridgeLower;
  /**
   * Passed to each wrapper's reconciler (theme, style environment, motion authoring, style runtime);
   * a function is read when a wrapper first mounts, for options the host knows only once running.
   */
  readonly reconciler?: HostIdentityOptions | (() => HostIdentityOptions);
  readonly legacyUsage?: LegacyUsage;
}

interface WrapperState {
  readonly reconciler: HostIdentityReconciler;
  revision: bigint;
  /** Native node to scene id of the last lowering, to translate the focused node back. */
  sceneOf: ReadonlyMap<bigint, string>;
  artifactsKey: string | null;
}

/**
 * Lowers each bridge wrapper's catalogue subtree through the legacy pipeline and
 * reconciles it under the wrapper's native view, in the direct root's id space.
 */
export function createBridgeMounter(options: BridgeMounterOptions): BridgeMounter {
  const shadow = new HostShadow();
  const states = new WeakMap<DirectInstance, WrapperState>();
  return {
    mount(wrapper: DirectInstance, context: BridgeMountContext): BridgeMountResult {
      let state = states.get(wrapper);
      const first = state === undefined;
      if (state === undefined) {
        state = {
          reconciler: new HostIdentityReconciler({
            ...(typeof options.reconciler === "function"
              ? options.reconciler()
              : options.reconciler),
            mount: { parent: wrapper.handle },
            nodeAllocator: options.nodeAllocator,
            ...(options.transactionAllocator === undefined
              ? {}
              : { transactionAllocator: options.transactionAllocator }),
          }),
          revision: 0n,
          sceneOf: new Map(),
          artifactsKey: null,
        };
        states.set(wrapper, state);
      }
      const element = hostNodeToElement(shadow.sync(wrapper), options.resolveAction);
      const revision = state.revision + 1n;
      const focusedScene =
        context.focusedNode === null ? undefined : state.sceneOf.get(context.focusedNode);
      const lowered = options.lower(element, {
        wrapper,
        viewport: context.viewport,
        focusedNodeId: focusedScene === undefined ? null : BigInt(focusedScene),
        baseRevision: state.revision === 0n ? null : state.revision,
        revision,
      });
      const reconciled = state.reconciler.reconcile(lowered.nativeRoot);
      state.revision = revision;

      const native = new Map<string, bigint>();
      const sceneOf = new Map<bigint, string>();
      for (const [sceneId, identity] of lowered.projection.targetIdentities) {
        const handle = reconciled.handles.get(identity);
        if (handle === undefined) continue;
        native.set(sceneId, handle.node);
        sceneOf.set(handle.node, sceneId);
      }
      state.sceneOf = sceneOf;
      const artifacts = remapArtifacts(lowered.artifacts, native);
      const key = artifactsKey(artifacts);
      const changed = key !== state.artifactsKey;
      state.artifactsKey = key;

      options.legacyUsage?.record(componentName(wrapper), first ? "mount" : "update");
      return {
        // The wrapper's commit op belongs to the direct root's transaction.
        mutations: reconciled.batch.operations.filter(
          (operation: SliceMutation) => operation.kind !== "commit",
        ),
        artifacts: changed ? artifacts : null,
      };
    },
    unmount(wrapper: DirectInstance): readonly SliceMutation[] {
      const state = states.get(wrapper);
      if (state === undefined) return [];
      states.delete(wrapper);
      // Runs element unmount lifecycles; the wrapper's own delete removes the native subtree.
      state.reconciler.dispose();
      return [];
    },
  };
}

function componentName(wrapper: DirectInstance): string {
  const name = wrapper.props.componentName;
  return wrapper.type === CATALOGUE_HOST && typeof name === "string" ? name : wrapper.type;
}
