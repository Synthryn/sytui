# Generic coding-agent integration

Use one small adapter between an external coding-agent runtime and SyTUI's
existing controllers. The adapter owns event identity and translates lifecycle
events; `AgentStreamController`, `ApprovalQueueController`, and
`QuestionQueueController` own bounded state. `Composer` emits a command, while
the application's action map owns submission and cancellation.

This recipe is deliberately transport-neutral. It does not choose an LLM,
network client, process runner, or provider policy. Feed it events from the
adapter you already have.

## Keep event translation at one boundary

Map each external event to one controller mutation:

| Event                            | Mutation                          |
| -------------------------------- | --------------------------------- |
| `assistant.started`              | append a running assistant entry  |
| `assistant.delta`                | append partial text to that entry |
| `assistant.completed`            | complete the entry                |
| `assistant.failed`               | fail the entry with an error      |
| `assistant.cancelled`            | cancel the entry                  |
| `tool.started`                   | append a running tool entry       |
| `tool.completed` / `tool.failed` | complete or fail the tool entry   |
| `approval.requested`             | enqueue an approval request       |
| `question.requested`             | enqueue a structured question     |

The event ID is the stream identity. A delta for a missing, completed, or
cancelled ID is rejected by the controller instead of creating a second row.
Treat a `false` result from `ingest` as a stale or malformed event and stop
applying that event; do not silently retry it against a newer request.

```tsx
/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import type {
  RenderContext,
  SytuiActionHandlers,
  SytuiControllerSource,
  UIActionContext,
  UIElement,
} from "sytui";
import {
  AgentStreamController,
  ApprovalQueueController,
  ControllerSet,
  QuestionQueueController,
  TextInputController,
  type AgentStreamEntry,
  type ApprovalRequest,
  type ControllerResult,
  type QuestionRequest,
} from "@sytui/controllers";
import {
  AgentStream,
  ApprovalQueue,
  Composer,
  QuestionQueue,
  Stack,
  Text,
  createActionRegistry,
  createControllerSetActionHandler,
} from "sytui/ui";

export type AgentEvent =
  | { readonly type: "assistant.started"; readonly id: string; readonly title?: string }
  | { readonly type: "assistant.delta"; readonly id: string; readonly text: string }
  | { readonly type: "assistant.completed"; readonly id: string; readonly content?: string }
  | { readonly type: "assistant.failed"; readonly id: string; readonly error: string }
  | { readonly type: "assistant.cancelled"; readonly id: string }
  | { readonly type: "tool.started"; readonly id: string; readonly tool: string }
  | { readonly type: "tool.completed"; readonly id: string; readonly content?: string }
  | { readonly type: "tool.failed"; readonly id: string; readonly error: string }
  | { readonly type: "tool.cancelled"; readonly id: string }
  | { readonly type: "approval.requested"; readonly request: ApprovalRequest }
  | { readonly type: "question.requested"; readonly request: QuestionRequest };

export interface AgentWorkspaceOptions {
  readonly maxStreamEntries?: number;
  readonly maxStreamBytes?: number;
}

export interface AgentWorkspace {
  readonly stream: AgentStreamController;
  readonly approvals: ApprovalQueueController;
  readonly questions: QuestionQueueController;
  readonly composer: TextInputController;
  readonly controllerSet: ControllerSet;
  readonly source: SytuiControllerSource<null>;
  /** Use this map with `createApp({ actions })`. */
  readonly actions: SytuiActionHandlers;
  /** Use the same handlers with a headless renderer or another registry host. */
  readonly actionRegistry: ReturnType<typeof createActionRegistry>;
  readonly ingest: (event: AgentEvent) => boolean;
  readonly view: (columns: number) => UIElement;
  readonly dispose: () => void;
}

type AgentPromptHandler = (prompt: string) => void;

export function createAgentWorkspace(
  onPrompt: AgentPromptHandler = () => undefined,
  options: AgentWorkspaceOptions = {},
): AgentWorkspace {
  const stream = new AgentStreamController({
    maxEntries: options.maxStreamEntries ?? 256,
    maxBytes: options.maxStreamBytes ?? 1_000_000,
  });
  const approvals = new ApprovalQueueController();
  const questions = new QuestionQueueController();
  const composer = new TextInputController({ multiline: true, maxLength: 4_096 });
  const controllerSet = new ControllerSet({ stream, approvals, questions, composer });
  let composerStatus: "idle" | "loading" | "error" | "success" = "idle";
  let composerMessage: string | undefined;

  const render = (_state: null, context?: RenderContext): UIElement => {
    const columns = context?.viewport.columns ?? 80;
    const compact = columns <= 20;
    return Stack({
      label: "coding agent workspace",
      direction: "column",
      children: [
        Text({ text: compact ? "agent" : "coding agent", tone: "accent" }),
        AgentStream({
          controller: stream,
          label: "agent output",
          columns,
          maxMaterialized: compact ? 4 : 12,
          followTail: true,
        }),
        ApprovalQueue({
          controller: approvals,
          label: "approvals",
          maxVisible: compact ? 1 : 4,
        }),
        QuestionQueue({
          controller: questions,
          label: "questions",
          columns,
          maxVisible: compact ? 1 : 4,
        }),
        Composer({
          controller: composer,
          label: "agent prompt",
          columns,
          loading: composerStatus === "loading",
          status: composerStatus,
          ...(composerMessage === undefined ? {} : { statusMessage: composerMessage }),
          submitCommandId: "agent.submit",
          cancelCommandId: "agent.cancel",
          showCancel: true,
        }),
      ],
    });
  };

  const stateSource = createAppSource<null>({ initialState: null, render });
  const source = createControllerSource({ controllers: controllerSet, source: stateSource });
  const setComposer = (
    status: "idle" | "loading" | "error" | "success",
    message?: string,
  ): void => {
    composerStatus = status;
    composerMessage = message;
    source.invalidate("local-action");
  };

  const ingest = (event: AgentEvent): boolean => {
    let result: ControllerResult<unknown>;
    switch (event.type) {
      case "assistant.started": {
        const entry: AgentStreamEntry = {
          id: event.id,
          kind: "assistant",
          status: "running",
          content: "",
          ...(event.title === undefined ? {} : { title: event.title }),
        };
        result = stream.append(entry);
        break;
      }
      case "assistant.delta":
        result = stream.appendText(event.id, event.text);
        break;
      case "assistant.completed":
        result =
          event.content === undefined
            ? stream.complete(event.id)
            : stream.complete(event.id, event.content);
        if (result.ok) setComposer("success", "complete");
        break;
      case "assistant.failed":
        result = stream.fail(event.id, event.error);
        if (result.ok) setComposer("error", "agent response failed");
        break;
      case "assistant.cancelled":
        result = stream.cancel(event.id);
        if (result.ok) setComposer("idle", "cancelled");
        break;
      case "tool.started":
        result = stream.append({
          id: event.id,
          kind: "tool",
          status: "running",
          content: "",
          tool: event.tool,
          title: event.tool,
        });
        break;
      case "tool.completed":
        result =
          event.content === undefined
            ? stream.complete(event.id)
            : stream.complete(event.id, event.content);
        break;
      case "tool.failed":
        result = stream.fail(event.id, event.error);
        break;
      case "tool.cancelled":
        result = stream.cancel(event.id);
        break;
      case "approval.requested":
        result = approvals.enqueue(event.request);
        break;
      case "question.requested":
        result = questions.enqueue(event.request);
        break;
    }
    return result.ok;
  };

  const controllerActions = {
    "approval.approve": "approvals",
    "approval.reject": "approvals",
    "approval.defer": "approvals",
    "question.select": "questions",
    "question.custom": "questions",
    "question.reply": "questions",
    "question.cancel": "questions",
    "question.expire": "questions",
  } as const;
  const controllerHandler = createControllerSetActionHandler(controllerSet, controllerActions);
  const actions: SytuiActionHandlers = Object.freeze({
    "approval.approve": controllerHandler,
    "approval.reject": controllerHandler,
    "approval.defer": controllerHandler,
    "question.select": controllerHandler,
    "question.custom": controllerHandler,
    "question.reply": controllerHandler,
    "question.cancel": controllerHandler,
    "question.expire": controllerHandler,
    "agent.submit": (_context: UIActionContext): void => {
      const prompt = composer.snapshot.value.trim();
      if (prompt.length === 0 || composerStatus === "loading") return;
      setComposer("loading", "waiting for agent...");
      try {
        onPrompt(prompt);
      } catch {
        setComposer("error", "unable to submit prompt");
      }
    },
    "agent.cancel": (_context: UIActionContext): void => {
      const activeId = stream.snapshot.activeId;
      if (activeId !== null) ingest({ type: "assistant.cancelled", id: activeId });
      else setComposer("idle", "cancelled");
    },
  });
  const actionRegistry = createActionRegistry();
  for (const [commandId, handler] of Object.entries(actions)) {
    const registered = actionRegistry.register(commandId, handler);
    if (!registered.ok) throw new Error(registered.error.code);
  }

  const view = (columns: number): UIElement => render(null, { viewport: { columns, rows: 24 } });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    source.dispose();
    controllerSet.dispose();
    stream.dispose();
    approvals.dispose();
    questions.dispose();
    composer.dispose();
  };

  return Object.freeze({
    stream,
    approvals,
    questions,
    composer,
    controllerSet,
    source,
    actions,
    actionRegistry,
    ingest,
    view,
    dispose,
  });
}
```

`createApp({ source: workspace.source, actions: workspace.actions })` is the
facade path. A headless harness can pass `workspace.actionRegistry` to
`createComponentTestRenderer`; both paths invoke the same controller adapter.
Keep queue action IDs stable, and let the queue's instance token travel through
the action binding. An old approve, reject, answer, or cancel action therefore
cannot resolve a newer request that reused the same visible ID.

## Share keyboard and pointer routes

The queue components already expose equivalent routes:

- approval rows use `Enter` for approve, `r` for reject, and `d` for defer;
- question options and reply/cancel controls expose keyboard routes and
  primary-pointer activation;
- the composer uses `Control+Enter` in its editor, `Enter` or the send control
  for submit, and `Escape` or the stop control while loading.

Do not add a second callback for a pointer click. Register each command once,
and exercise both routes against the same current scene. The action registry
rejects a stale scene target; render again after a controller mutation before
dispatching the next event.

## Keep the stream bounded and the render useful

Set both stream limits for the expected session size. `appendText` keeps only a
bounded newest tail of a running entry, while `AgentStream` materializes only
the visible tail. `QuestionQueue` and `ApprovalQueue` also cap visible rows;
their omitted-count text is preferable to silently dropping work.

Run the same headless assertions at 120 and 20 columns. Check frame dimensions,
semantic names, queue outcomes, and tail text—not ANSI escapes or pixel
coordinates. The 20-column route should still expose the agent output,
approval/question state, and a focused composer input. Use a PTY check only when
terminal ownership, resize delivery, or physical output is the risk.

For focused controller and rendering contracts, see the
[controllers reference](../reference/controllers.md),
[testing recipe](testing.md), and component references for
[`AgentStream`](../reference/components/agent-stream.md),
[`ApprovalQueue`](../reference/components/approval-queue.md),
[`QuestionQueue`](../reference/components/question-queue.md), and
[`Composer`](../reference/components/composer.md).
