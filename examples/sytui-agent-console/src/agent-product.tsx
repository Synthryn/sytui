import { useSyncExternalStore, type ReactElement } from "react";
import { Button, GridList, GridListItem, Heading } from "sytui";
import { useRenderContext } from "@sytui/react";
import { AgentStream } from "./components.tsx";
import { createConsoleStore, type ConsoleStore } from "./console-store.ts";
import { TranscriptStore, type TranscriptEntry } from "./transcript.ts";

export interface ApprovalRequest {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly risk: "low" | "medium" | "high";
  readonly tool: string;
}

export interface ApprovalDecision {
  readonly id: string;
  readonly decision: "approved" | "denied";
}

export interface ApprovalState {
  readonly pending: readonly ApprovalRequest[];
  readonly history: readonly ApprovalDecision[];
}

export interface AgentProductModel {
  /** The product surface as one React element for `run` or a test root. */
  readonly element: ReactElement;
  /** Moves whenever the approval queue or the stream changes. */
  readonly store: ConsoleStore<ApprovalState>;
  readonly stream: TranscriptStore;
  readonly approve: (id: string) => void;
  readonly deny: (id: string) => void;
  readonly dispose: () => void;
}

const INITIAL_STREAM: readonly TranscriptEntry[] = Object.freeze([
  Object.freeze({
    id: "assistant-1",
    kind: "markdown" as const,
    role: "assistant" as const,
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

const BUTTON =
  "px-2 bg-primary text-primary-foreground data-[hovered]:bg-primary/80 data-[focus-visible]:underline";

/** A tiny external-product-shaped surface used by the packed-consumer gate. */
export function createAgentProductModel(): AgentProductModel {
  const stream = new TranscriptStore(INITIAL_STREAM, { maxEntries: 64, maxBytes: 1_000_000 });
  const store = createConsoleStore<ApprovalState>({ pending: [INITIAL_APPROVAL], history: [] });
  const unsubscribe = stream.subscribe(() => store.touch());
  const decide = (id: string, decision: ApprovalDecision["decision"]): void =>
    store.update((state) =>
      state.pending.some((request) => request.id === id)
        ? {
            pending: state.pending.filter((request) => request.id !== id),
            history: [...state.history, { id, decision }],
          }
        : state,
    );
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    store.dispose();
    stream.dispose();
  };
  return Object.freeze<AgentProductModel>({
    element: <AgentProductView store={store} stream={stream} decide={decide} />,
    store,
    stream,
    approve: (id) => decide(id, "approved"),
    deny: (id) => decide(id, "denied"),
    dispose,
  });
}

interface AgentProductViewProps {
  readonly store: ConsoleStore<ApprovalState>;
  readonly stream: TranscriptStore;
  readonly decide: (id: string, decision: ApprovalDecision["decision"]) => void;
}

function AgentProductView({ store, stream, decide }: AgentProductViewProps): ReactElement {
  const { state } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const compact = useRenderContext().viewport.columns < 40;
  const { entries, trimmed } = stream.snapshot;
  return (
    <view className="flex flex-col" aria-label="agent product">
      <text className="text-primary font-bold">{compact ? "agent" : "agent product"}</text>
      <AgentStream
        label="agent stream"
        emptyLabel="no agent output yet"
        entries={entries}
        trimmed={trimmed}
        rows={compact ? 2 : 4}
      />
      <GridList
        aria-label="approval queue"
        items={state.pending}
        renderEmptyState={() => "no pending approvals"}
        className="flex flex-col"
      >
        {(request) => (
          <GridListItem id={request.id} textValue={request.title}>
            <view className="flex flex-col">
              <Heading level={3} className="font-bold">
                {request.title}
              </Heading>
              <text className="text-muted-foreground">
                {`${request.tool} (${request.risk} risk): ${request.description}`}
              </text>
              <view className="flex flex-row gap-1">
                <Button
                  aria-label="approve"
                  onPress={() => decide(request.id, "approved")}
                  className={BUTTON}
                >
                  approve
                </Button>
                <Button
                  aria-label="deny"
                  onPress={() => decide(request.id, "denied")}
                  className={BUTTON}
                >
                  deny
                </Button>
              </view>
            </view>
          </GridListItem>
        )}
      </GridList>
    </view>
  );
}
