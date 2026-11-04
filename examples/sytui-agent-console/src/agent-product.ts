import {
  createControllerSource,
  type SytuiActionHandlers,
  type SytuiControllerSource,
  type UIElement,
} from "sytui";
import { createStateSource } from "./state-source.ts";
import {
  AgentStream,
  AgentStreamController,
  ApprovalQueue,
  ApprovalQueueController,
  ControllerSet,
  createControllerSetActionHandler,
  Stack,
  Text,
  type AgentStreamEntry,
  type ApprovalRequest,
} from "sytui/ui";

export interface AgentProductModel {
  readonly source: SytuiControllerSource<null>;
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
  const source = createControllerSource({
    controllers,
    source: createStateSource<null>({
      initialState: null,
      render: (_state, context): UIElement => {
        const columns = context?.viewport.columns ?? 80;
        return Stack({
          label: "agent product",
          direction: "column",
          children: [
            Text({ text: columns < 40 ? "agent" : "agent product", tone: "accent" }),
            AgentStream({
              controller: stream,
              label: "agent stream",
              columns,
              maxMaterialized: columns < 40 ? 2 : 4,
              followTail: true,
            }),
            ApprovalQueue({
              controller: approvals,
              label: "approval queue",
              maxVisible: 1,
            }),
          ],
        });
      },
    }),
  });
  const handler = createControllerSetActionHandler(controllers, {
    "approval.approve": "approvals",
  });
  const actions: SytuiActionHandlers = Object.freeze({ "approval.approve": handler });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    source.dispose();
    controllers.dispose();
    stream.dispose();
    approvals.dispose();
  };

  return Object.freeze({ source, actions, stream, approvals, dispose });
}
