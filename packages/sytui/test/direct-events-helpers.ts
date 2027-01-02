import { createElement, type ReactElement, type ReactNode } from "react";
import type { CommandDefinition, CommandInvocation } from "../src/core/interaction-shared.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  createNativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type NativeInputAdmission,
  type NativeInteractionRouteBridge,
  type SemanticEvent,
} from "../src/host/index.ts";
import type { SliceHandle } from "../src/jsx/index.ts";
import { createDirectRoot, type DirectRoot } from "../src/react/index.ts";
import { createDirectEvents } from "../src/direct-events.ts";
import type { DirectEventsOptions, DirectInputHooks } from "../src/direct-event-types.ts";
import {
  createDirectInteractionGraph,
  type DirectInteractionGraph,
} from "../src/direct-interaction-graph.ts";
import { routeNativeInput, type NativeInputRouteState } from "../src/native-facade-input.ts";

/** `createElement` for the host intrinsics, whose prop types this suite does not need. */
export function h(
  type: string,
  props: Record<string, unknown> | null,
  ...children: ReactNode[]
): ReactElement {
  return createElement(type, props, ...children);
}

export function defined<Value>(value: Value | null | undefined, what: string): Value {
  if (value === undefined || value === null) throw new Error(`${what} is missing`);
  return value;
}

export interface DirectFixture {
  readonly root: DirectRoot;
  readonly graph: DirectInteractionGraph;
  readonly events: DirectInputHooks;
  readonly host: InputInteractionHost;
  readonly bridge: NativeInteractionRouteBridge;
  readonly snapshots: InputInteractionArtifactSnapshot[];
  /** Renders, publishes the interaction snapshot like a native commit would, and syncs focus. */
  render(element: ReactElement): void;
  /** The native node id of the element with this `id` prop. */
  node(id: string): bigint;
  key(
    key: string,
    phase?: "press" | "release",
    modifiers?: readonly ("shift" | "control")[],
  ): Promise<void>;
  pointer(phase: "move" | "press" | "release" | "cancel", id: string | null): Promise<void>;
}

const REVISION = { major: 0, minor: 1 } as const;

export function createFixture(
  options: {
    /** Commands the app declares beside the tree's own, published with each render. */
    readonly bindings?: readonly CommandDefinition[];
    readonly onCommand?: (invocation: CommandInvocation) => undefined;
    readonly notify?: (message: string) => void;
    readonly hitAt?: DirectEventsOptions["hitAt"];
  } = {},
): DirectFixture {
  let host!: InputInteractionHost;
  let nodes = 1n;
  let transactions = 1n;
  let sequence = 0n;
  let scene = 0n;
  const ids = new Map<string, bigint>();
  const snapshots: InputInteractionArtifactSnapshot[] = [];
  const graph = createDirectInteractionGraph({
    focusedNode: () => host.snapshot.focusedNodeId,
    requestFocus: (node) => {
      const result = host.requestFocus(node);
      if (!result.ok) throw new Error(result.error.remedy);
    },
    releaseFocus: () => void host.focusNode(null),
  });
  host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    keyboardContext: (published) => events.keyboardContext(published),
    ...(options.onCommand === undefined ? {} : { onCommand: options.onCommand }),
  });
  const root = createDirectRoot({
    nodeAllocator: {
      next: (): SliceHandle => ({ session: 1n, node: nodes++, generation: 1n }),
    },
    transactionAllocator: { allocate: (): bigint => transactions++ },
    interactionGraph: graph,
    onError: (error) => {
      throw error;
    },
  });
  const events = createDirectEvents({
    graph,
    batch: (run) => root.flushSync(run),
    setInputValue: (instance, value) => root.setInputValue(instance, value),
    setInputCaret: (instance, caret) => root.setInputCaret(instance, caret),
    subscribeCommits: (listener) => root.subscribe(listener),
    ...(options.notify === undefined ? {} : { notify: options.notify }),
    ...(options.hitAt === undefined ? {} : { hitAt: options.hitAt }),
  });
  const bridge = createNativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: "1",
    routeGeneration: "native-1",
  });
  const state: NativeInputRouteState = {
    routeBridge: bridge,
    pending: null,
    inputAdmissions: [],
    consumeInterrupts: false,
    suppressNativeResize: undefined,
    setPending: () => undefined,
    directEvents: events,
  };
  const admission = (event: SemanticEvent): NativeInputAdmission => ({
    sequence: event.sequence.toString(10),
    admissionId: `admission-${event.sequence.toString(10)}`,
    transaction: scene.toString(10),
    sceneRevision: scene.toString(10),
    rootEpoch: "1",
  });
  const route = (event: SemanticEvent): Promise<void> =>
    routeNativeInput(state, { revision: REVISION, events: [event] }, [admission(event)]);

  const fixture: DirectFixture = {
    root,
    graph,
    events,
    host,
    bridge,
    snapshots,
    render(element) {
      root.render(element);
      const commit = root.take();
      if (commit === null) return;
      for (const [id, handle] of commit.handles) ids.set(id, handle.node);
      scene = commit.revision;
      const built = graph.snapshot(commit.revision, 1n);
      const snapshot =
        options.bindings === undefined
          ? built
          : { ...built, bindings: [...built.bindings, ...options.bindings] };
      snapshots.push(snapshot);
      const replaced = host.replaceArtifacts(snapshot);
      if (!replaced.ok) throw new Error(JSON.stringify(replaced.error));
      const published = bridge.publish({
        sessionGeneration: "1",
        sceneRevision: scene.toString(10),
        commit: {
          acknowledged: true,
          transaction: scene.toString(10),
          sessionGeneration: "1",
          sceneRevision: scene.toString(10),
          rootEpoch: "1",
          viewport: { columns: 80, rows: 24 },
        },
        targets: snapshot.targets.map((target) => ({
          session: 1n,
          node: target.nodeId,
          generation: 1n,
        })),
        hitRegions: snapshot.targets.map((target, index) => ({
          target: { session: 1n, node: target.nodeId, generation: 1n },
          owner: { session: 1n, node: target.nodeId, generation: 1n },
          rect: { column: index, row: 0, width: 1, height: 1 },
        })),
        focusCandidates: [],
      });
      if (!published.ok) throw new Error(JSON.stringify(published.error));
      events.syncFocus();
    },
    node(id) {
      const node = ids.get(id);
      if (node === undefined) throw new Error(`no element with id ${id}`);
      return node;
    },
    key(key, phase = "press", modifiers = []) {
      sequence += 1n;
      return route({
        kind: "key",
        sequence,
        target: null,
        token: null,
        key,
        text: key.length === 1 ? key : null,
        modifiers: [...modifiers],
        modifierBits: modifiers.length === 0 ? 0 : 1,
        phase,
      });
    },
    pointer(phase, id) {
      sequence += 1n;
      const node = id === null ? null : fixture.node(id);
      const index = snapshots.at(-1)?.targets.findIndex((target) => target.nodeId === node);
      return route({
        kind: "pointer",
        sequence,
        target: node === null ? null : { session: 1n, node, generation: 1n },
        pointer: 1n,
        phase,
        button: "primary",
        column: index === undefined || index < 0 ? 79 : index,
        row: 0,
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: [],
        modifierBits: 0,
      });
    },
  };
  return fixture;
}
