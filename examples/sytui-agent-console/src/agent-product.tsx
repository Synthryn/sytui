import { useSyncExternalStore, type ReactElement } from "react";
import { AgentStream, ApprovalQueue, Stack, Text, useRenderContext } from "@sytui/react";
import type { SytuiActionHandlers } from "sytui";
import {
  AgentStreamController,
  ApprovalQueueController,
  ControllerSet,
  createControllerSetActionHandler,
  type AgentStreamEntry,
  type ApprovalRequest,
} from "sytui/ui";
import { createConsoleStore, type ConsoleStore } from "./console-store.ts";

export interface AgentProductModel {
  /** The product surface as one React element for `createReactApp` or a test root. */
  readonly element: ReactElement;
  /** Moves whenever a controller changes. */
  readonly store: ConsoleStore<null>;
  readonly actions: SytuiActionHandlers;
  readonly stream: AgentStreamController;
  readonly approvals: ApprovalQueueController;
  readonly dispose: () => void;
}

const INITIAL_STREAM: readonly AgentStreamEntry[] = Object.freeze([
  Object.freeze({
    id: "assistant-1",
    kind: "assistant",
    status: "running",
    title: "assistant",
    content: "Inspecting the repository",
  }),
]);

const INITIAL_APPROVAL: ApprovalRequest = Object.freeze({
  id: "approval-1",
  title: "Run the test suite",
  description: "The agent wants to execute the local checks.",
  risk: "medium",
  tool: "shell",
});

/** A tiny external-product-shaped surface used by the packed-consumer gate. */
export function createAgentProductModel(): AgentProductModel {
  const stream = new AgentStreamController({ entries: INITIAL_STREAM, maxEntries: 64 });
  const approvals = new ApprovalQueueController({
    pending: [INITIAL_APPROVAL],
    instanceTokenFactory: () => "agent-product-token",
  });
  const controllers = new ControllerSet({ stream, approvals });
  const store = createConsoleStore<null>(null);
  const unsubscribe = controllers.subscribe(() => store.touch());
  const element = <AgentProductView store={store} stream={stream} approvals={approvals} />;
  const handler = createControllerSetActionHandler(controllers, {
    "approval.approve": "approvals",
  });
  const actions: SytuiActionHandlers = Object.freeze({ "approval.approve": handler });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    store.dispose();
    controllers.dispose();
    stream.dispose();
    approvals.dispose();
  };

  return Object.freeze({ element, store, actions, stream, approvals, dispose });
}

interface AgentProductViewProps {
  readonly store: ConsoleStore<null>;
  readonly stream: AgentStreamController;
  readonly approvals: ApprovalQueueController;
}

function AgentProductView({ store, stream, approvals }: AgentProductViewProps): ReactElement {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const columns = useRenderContext().viewport.columns;
  const compact = columns < 40;
  return (
    <Stack label="agent product" direction="column">
      <Text text={compact ? "agent" : "agent product"} tone="accent" />
      <AgentStream
        controller={stream}
        label="agent stream"
        columns={columns}
        maxMaterialized={compact ? 2 : 4}
        followTail
      />
      <ApprovalQueue controller={approvals} label="approval queue" maxVisible={1} />
    </Stack>
  );
}
