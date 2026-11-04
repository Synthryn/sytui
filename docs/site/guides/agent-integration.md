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

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { useSyncExternalStore, type ReactElement } from "react";
import {
  AgentStream,
  ApprovalQueue,
  Composer,
  QuestionQueue,
  Stack,
  Text,
  useRenderContext,
} from "@sytui/react";
import type { SytuiActionHandlers, UIActionContext } from "sytui";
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
import { createActionRegistry, createControllerSetActionHandler } from "sytui/ui";

type ComposerStatus = "idle" | "loading" | "error" | "success";

/** View state: the Composer status plus a revision that moves when any controller changes. */
interface ViewState {
  readonly composerStatus: ComposerStatus;
  readonly composerMessage: string | undefined;
  readonly revision: number;
}

function createStore<State>(initialState: State) {
  let state = initialState;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updateState(update: (current: State) => State): void {
      state = update(state);
      for (const listener of listeners) listener();
    },
  };
}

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
  /** Cancels the submitted external run identified by the assistant ID. */
  readonly onCancel?: (runId: string) => void;
}

export interface AgentWorkspace {
  readonly stream: AgentStreamController;
  readonly approvals: ApprovalQueueController;
  readonly questions: QuestionQueueController;
  readonly composer: TextInputController;
  readonly controllerSet: ControllerSet;
  /** Render this inside `createReactApp({ element })` or a test root. */
  readonly element: ReactElement;
  /** Use this map with `createReactApp({ actions })`. */
  readonly actions: SytuiActionHandlers;
  /** Use the same handlers with a headless renderer or another registry host. */
  readonly actionRegistry: ReturnType<typeof createActionRegistry>;
  readonly ingest: (event: AgentEvent) => boolean;
  readonly dispose: () => void;
}

type AgentPromptHandler = (prompt: string, runId: string) => void | Promise<void>;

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
  const onCancel = options.onCancel ?? (() => undefined);
  const store = createStore<ViewState>({
    composerStatus: "idle",
    composerMessage: undefined,
    revision: 0,
  });
  const unsubscribeControllers = controllerSet.subscribe(() =>
    store.updateState((view) => ({ ...view, revision: view.revision + 1 })),
  );
  let activeAssistantId: string | null = null;
  let nextRunId = 0n;

  function WorkspaceView(): ReactElement {
    const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const columns = useRenderContext().viewport.columns;
    const compact = columns <= 20;
    return (
      <Stack label="coding agent workspace" direction="column">
        <Text text={compact ? "agent" : "coding agent"} tone="accent" />
        <AgentStream
          controller={stream}
          label="agent output"
          columns={columns}
          maxMaterialized={compact ? 4 : 12}
          followTail={true}
        />
        <ApprovalQueue controller={approvals} label="approvals" maxVisible={compact ? 1 : 4} />
        <QuestionQueue
          controller={questions}
          label="questions"
          columns={columns}
          maxVisible={compact ? 1 : 4}
        />
        <Composer
          controller={composer}
          label="agent prompt"
          columns={columns}
          loading={view.composerStatus === "loading"}
          status={view.composerStatus}
          {...(view.composerMessage === undefined ? {} : { statusMessage: view.composerMessage })}
          submitCommandId="agent.submit"
          cancelCommandId="agent.cancel"
          showCancel={true}
        />
      </Stack>
    );
  }

  const setComposer = (status: ComposerStatus, message?: string): void => {
    store.updateState((view) => ({ ...view, composerStatus: status, composerMessage: message }));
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
        if (result.ok) {
          if (activeAssistantId === event.id) activeAssistantId = null;
          setComposer("success", "complete");
        }
        break;
      case "assistant.failed":
        result = stream.fail(event.id, event.error);
        if (result.ok) {
          if (activeAssistantId === event.id) activeAssistantId = null;
          setComposer("error", "agent response failed");
        }
        break;
      case "assistant.cancelled":
        result = stream.cancel(event.id);
        if (result.ok) {
          if (activeAssistantId === event.id) activeAssistantId = null;
          setComposer("idle", "cancelled");
        }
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
    "agent.submit": async (_context: UIActionContext): Promise<void> => {
      const prompt = composer.snapshot.value.trim();
      if (prompt.length === 0 || store.getSnapshot().composerStatus === "loading") return;
      const runId = `assistant-run-${String(++nextRunId)}`;
      activeAssistantId = runId;
      setComposer("loading", "waiting for agent...");
      try {
        await onPrompt(prompt, runId);
      } catch {
        if (activeAssistantId === runId) {
          activeAssistantId = null;
          setComposer("error", "unable to submit prompt");
        }
      }
    },
    "agent.cancel": (_context: UIActionContext): void => {
      const runId = activeAssistantId;
      if (runId === null) {
        setComposer("idle", "cancelled");
        return;
      }
      try {
        onCancel(runId);
      } catch {
        setComposer("error", "unable to cancel agent");
        return;
      }
      const cancelled = stream.cancel(runId);
      if (cancelled.ok || activeAssistantId === runId) activeAssistantId = null;
      setComposer("idle", "cancelled");
    },
  });
  const actionRegistry = createActionRegistry();
  for (const [commandId, handler] of Object.entries(actions)) {
    const registered = actionRegistry.register(commandId, handler);
    if (!registered.ok) throw new Error(registered.error.code);
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribeControllers();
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
    element: <WorkspaceView />,
    actions,
    actionRegistry,
    ingest,
    dispose,
  });
}
```

`createReactApp({ element: workspace.element, actions: workspace.actions })` is the
facade path. A headless harness renders `workspace.element` in a `createRoot({ actions })`
and passes `root.actionRegistry` to `createComponentTestRenderer`; both paths invoke the same
controller adapter.
`onPrompt` receives the submitted prompt and its generated assistant/run ID;
return a promise when the external transport is asynchronous. Pass
`onCancel` in the options to cancel that same run ID. A late resolution or
rejection from an older submission cannot change the state of a newer one; a
rejection from the current submission is caught and shown as a Composer error.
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

`agent.cancel` calls `onCancel` with only the submitted assistant/run ID and
then cancels that assistant entry. It does not use the stream's generic active
entry, so a concurrently running tool remains running. The stop button and
`Escape` return the Composer to idle only after the cancellation request was
admitted; a callback failure stays visible as an error.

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

## Verify an external consumer

The repository's `examples/sytui-agent-console` fixture is an
external-product-shaped consumer, not a workspace import shortcut. Its packed
gate builds local archives, installs them with an empty npm cache and isolated
`HOME`, checks the producer revision and archive SHA-256 values, and rejects
resolutions outside the consumer's `node_modules`:

```sh
mise exec node@22 -- npm run build
mise exec node@22 -- npm --prefix examples/sytui-agent-console run build
mise exec node@22 -- npm --prefix examples/sytui-agent-console run pack:install:node
```

The probe renders `AgentStream` and `ApprovalQueue` from the public
`sytui/ui` boundary and dispatches an approval action. It does not publish to
npm or require a registry, credentials, or network access.
