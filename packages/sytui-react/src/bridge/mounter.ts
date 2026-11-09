import { createStyleStateSnapshot, type StyleStateSnapshot } from "@sytui/core";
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
import type { BridgeOverlay } from "./overlay.ts";
import { HostShadow } from "./shadow.ts";

/** What the host's legacy pipeline made of one bridge element. */
export interface BridgeLowering {
  /** The semantic projection of the element, for its scene-id to host-identity map. */
  readonly projection: SemanticProjection;
  /** Interaction and accessibility artifacts of that scene, ids still scene-local. */
  readonly artifacts: SemanticArtifacts;
  /** The tree to reconcile (the projection's `nativeRoot` after native admission and glyph projection). */
  readonly nativeRoot: UIElement;
  /** Receives the final scene-to-native identities for host-owned input bindings. */
  readonly onReconciled?: (native: ReadonlyMap<string, bigint>) => void;
}

export interface BridgeLowerRequest {
  readonly wrapper: DirectInstance;
  readonly viewport: UIViewport;
  /** Scene id of the focused node when it lives in this subtree, else null. */
  readonly focusedNodeId: bigint | null;
  /** Scene revision pair of this wrapper's previous lowering (null = first). */
  readonly baseRevision: bigint | null;
  readonly revision: bigint;
  /**
   * Committed focus, hover, pressed, disabled and selected state of this subtree, keyed by the scene
   * ids of its previous lowering; undefined on the first mount or when nothing in it is stateful.
   * The host forwards it as `styleState` of the semantic lowering.
   */
  readonly styleState: StyleStateSnapshot | undefined;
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
  /** Scene-local artifacts of the last lowering, the committed state the next lowering styles from. */
  committed: SemanticArtifacts | null;
}

/**
 * Lowers each bridge wrapper's catalogue subtree through the legacy pipeline and
 * reconciles it under the wrapper's parent, in the direct root's id space.
 */
export function createBridgeMounter(options: BridgeMounterOptions): BridgeMounter {
  const shadow = new HostShadow();
  const states = new WeakMap<DirectInstance, WrapperState>();
  const overlays = new Map<DirectInstance, BridgeOverlay>();
  return {
    mount(wrapper: DirectInstance, context: BridgeMountContext): BridgeMountResult {
      let state = states.get(wrapper);
      const first = state === undefined;
      let parent = wrapper.parent;
      // A theme scope has no node: the lowered subtree goes under the native parent.
      while (parent?.kind === "scope") parent = parent.parent;
      if (parent === null) throw new TypeError("a bridge wrapper must be attached to mount");
      if (state === undefined) {
        state = {
          reconciler: new HostIdentityReconciler({
            ...(typeof options.reconciler === "function"
              ? options.reconciler()
              : options.reconciler),
            mount: { parent: parent.handle },
            nodeAllocator: options.nodeAllocator,
            ...(options.transactionAllocator === undefined
              ? {}
              : { transactionAllocator: options.transactionAllocator }),
          }),
          revision: 0n,
          sceneOf: new Map(),
          artifactsKey: null,
          committed: null,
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
        styleState: styleStateOf(state, context),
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
      lowered.onReconciled?.(native);
      state.committed = lowered.artifacts;
      const artifacts = remapArtifacts(lowered.artifacts, native);
      const key = artifactsKey(artifacts);
      const changed = key !== state.artifactsKey;
      state.artifactsKey = key;

      options.legacyUsage?.record(componentName(wrapper), first ? "mount" : "update");
      if (containsOverlay(lowered.nativeRoot)) {
        overlays.set(wrapper, {
          request: {
            nativeRoot: lowered.nativeRoot,
            scene: lowered.projection.scene,
            syntheticNodeIds: lowered.projection.syntheticNodeIds,
            viewport: context.viewport,
          },
          handles: reconciled.handles,
        });
      } else overlays.delete(wrapper);
      const root = reconciled.handles.get(ROOT_IDENTITY);
      if (root === undefined) throw new TypeError("the bridge subtree has no native root");
      return {
        root,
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
      overlays.delete(wrapper);
      // Runs element unmount lifecycles; the wrapper's own delete removes the native subtree.
      state.reconciler.dispose();
      return [];
    },
    overlays: () => [...overlays.values()],
    owns(wrapper: DirectInstance, node: bigint): boolean {
      return states.get(wrapper)?.sceneOf.has(node) ?? false;
    },
  };
}

function containsOverlay(element: UIElement): boolean {
  return element.kind === "overlay" || element.children.some(containsOverlay);
}

/** The reconciler's identity for the root of the element it was given. */
const ROOT_IDENTITY = "root";

/** What the pipeline needs to style `state`'s subtree from the committed host state, in scene ids. */
function styleStateOf(
  state: WrapperState,
  context: BridgeMountContext,
): StyleStateSnapshot | undefined {
  const committed = state.committed;
  if (committed === null) return undefined;
  const targets = new Set(
    committed.interaction.targets.map((target) => target.nodeId.toString(10)),
  );
  const sceneOf = (node: bigint | null): bigint | null => {
    const scene = node === null ? undefined : state.sceneOf.get(node);
    return scene !== undefined && targets.has(scene) ? BigInt(scene) : null;
  };
  const flagged = (flag: "disabled" | "selected"): bigint[] =>
    committed.accessibility.nodes.flatMap((node) =>
      node.state[flag] && targets.has(node.id) ? [BigInt(node.id)] : [],
    );
  const active = sceneOf(context.activeNode);
  return createStyleStateSnapshot({
    interaction: committed.interaction,
    focusedNodeId: sceneOf(context.focusedNode),
    hoveredNodeId: sceneOf(context.hoveredNode),
    activeNodeIds: active === null ? [] : [active],
    disabledNodeIds: flagged("disabled"),
    selectedNodeIds: flagged("selected"),
  });
}

function componentName(wrapper: DirectInstance): string {
  const name = wrapper.props.componentName;
  return wrapper.type === CATALOGUE_HOST && typeof name === "string" ? name : wrapper.type;
}
