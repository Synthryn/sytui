# Website-style chat layout

## Build the screen from public surfaces

Keep the same hierarchy you would use on a website, but let SyTUI measure it
in terminal cells: a full canvas, a centered bounded stage, thread navigation,
a bounded scrollable message page, and a compact composer. Use theme tokens
and `className` utilities instead of terminal escape sequences or hand-written
cell geometry.

Pass `CHAT_THEME` and `CHAT_ACTIONS` to `runReactApp` or `createReactApp` so the host
resolves these tokens and commands; the view itself remains independent of
terminal escape sequences.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import type { ReactElement } from "react";
import {
  AppShell,
  Button,
  Composer,
  Panel,
  ScrollArea,
  Stack,
  Text,
  ToastStack,
  useRenderContext,
  useSyncExternalStore,
} from "@sytui/react";
import { cx, type RenderContext, type SytuiMeasuredScroll } from "sytui";
import {
  createActionBinding,
  dispatchControllerAction,
  UI_THEME_PRESETS,
  VirtualizationController,
  withUIThemeGlyphs,
  type UIActionContext,
} from "sytui/ui";

function createStore<State>(initialState: State) {
  let state = initialState;
  const listeners = new Set<() => void>();
  const store = {
    getSnapshot: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next: State): void {
      state = next;
      for (const listener of listeners) listener();
    },
    updateState(update: (current: State) => State): void {
      store.setState(update(state));
    },
  };
  return store;
}

type ThreadId = "product" | "support";
type ChatMessage = Readonly<{ id: number; role: "assistant" | "you"; content: string }>;
type ChatState = Readonly<{
  threadId: ThreadId;
  messages: readonly ChatMessage[];
  followTail: boolean;
  pending: number;
}>;

const MAX_RECENT_MESSAGES = 64;
const TIMELINE_ID = "1659001659";
const makeHistory = (threadId: ThreadId): ChatMessage[] =>
  Array.from({ length: 32 }, (_, index): ChatMessage => ({
    id: (threadId === "product" ? 10_000 : 20_000) + index,
    role: index % 2 === 0 ? "you" : "assistant",
    content: `${threadId === "product" ? "release" : "guide"} note ${String(index + 1).padStart(2, "0")}`,
  }));
const history: Record<ThreadId, ChatMessage[]> = {
  product: makeHistory("product"),
  support: makeHistory("support"),
};
const timeline = new VirtualizationController({
  itemCount: history.product.length,
  viewportSize: 8,
  offset: history.product.length - 8,
});
const binding = (commandId: string, title: string, key: string) =>
  createActionBinding({
    commandId,
    title,
    keyboardRoutes: [{ keys: [key] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  });
const productBinding = binding("chat.thread.product", "open product thread", "Enter");
const supportBinding = binding("chat.thread.support", "open support thread", "Enter");
const olderBinding = binding("chat.timeline.older", "load older messages", "o");
const latestBinding = binding("chat.timeline.latest", "show new messages", "n");

export const chatSource = createStore({
  threadId: "product" as ThreadId,
  messages: history.product.slice(),
  followTail: true,
  pending: 0,
});

export function ChatSourceView(): ReactElement {
  const state = useSyncExternalStore(chatSource.subscribe, chatSource.getSnapshot);
  const context = useRenderContext<RenderContext>();
  const { viewport } = context;
  const measured = context.measuredScrollFor?.(TIMELINE_ID) ?? null;
  const requestedOffset = timeline.snapshot.offset;
  const wasAtEnd = requestedOffset === timeline.snapshot.maxOffset;
  if (measured !== null) {
    const synced = timeline.syncMeasuredCommit(measured.commit, measured.target, TIMELINE_ID);
    if (synced.ok) {
      // The applied measurement can predate the command that requested this render.
      if (state.followTail && wasAtEnd) timeline.end();
      else timeline.scrollTo(requestedOffset);
    }
  }
  return WebsiteChat({ columns: viewport.columns, state, measured });
}

function selectThread(threadId: ThreadId): void {
  timeline.end();
  chatSource.updateState((state) => ({
    ...state,
    threadId,
    messages: history[threadId].slice(),
    followTail: true,
    pending: 0,
  }));
}

function loadOlderMessages(): void {
  const result = timeline.pageUp();
  if (!result.ok) throw new Error("timeline paging was rejected");
  chatSource.updateState((current) => ({
    ...current,
    followTail: false,
  }));
}

function showLatestMessages(): void {
  timeline.end();
  chatSource.updateState((current) => ({
    ...current,
    messages: history[current.threadId].slice(),
    followTail: true,
    pending: 0,
  }));
}

export function appendChatMessage(threadId: ThreadId, message: ChatMessage): void {
  const messages = history[threadId];
  messages.push(message);
  if (messages.length > MAX_RECENT_MESSAGES) messages.shift();
  const state = chatSource.getSnapshot();
  if (state.threadId !== threadId) return;
  if (!state.followTail || timeline.snapshot.offset !== timeline.snapshot.maxOffset) {
    chatSource.updateState((current) => ({
      ...current,
      pending: current.pending + 1,
    }));
    return;
  }
  timeline.end();
  chatSource.updateState((current) => ({
    ...current,
    messages: history[threadId].slice(),
    followTail: true,
    pending: 0,
  }));
}

function scrollTimeline(context: UIActionContext): void {
  const result = dispatchControllerAction(timeline, context);
  if (!result.ok) throw new Error("timeline scroll was rejected");
  chatSource.updateState((state) => ({
    ...state,
    followTail: result.value.snapshot.offset === result.value.snapshot.maxOffset,
  }));
}

export const CHAT_ACTIONS = Object.freeze({
  "chat.thread.product": (): void => selectThread("product"),
  "chat.thread.support": (): void => selectThread("support"),
  "chat.timeline.older": loadOlderMessages,
  "chat.timeline.latest": showLatestMessages,
  "virtualization.scroll": scrollTimeline,
  "chat.send": (): void => undefined,
  "chat.cancel": (): void => undefined,
});
export const CHAT_THEME = withUIThemeGlyphs(UI_THEME_PRESETS.dark);

export function WebsiteChat({
  columns,
  state,
  measured,
}: {
  columns: number;
  state: ChatState;
  measured: SytuiMeasuredScroll | null;
}): ReactElement {
  const narrow = columns < 80;
  return (
    <AppShell columns={columns} rows={24} label="assistant workspace">
      <Panel className={cx("col w-full h-full bg-canvas")} label="chat canvas">
        <Panel
          className={cx("col w-full h-full justify-center items-center", narrow && "items-stretch")}
          label="chat stage"
        >
          <Panel
            className={cx("col gap-1 p-1 bg-surface border-border", !narrow && "w-72")}
            label="conversation"
          >
            <Stack
              className={cx("gap-1 w-full", narrow ? "col" : "row")}
              direction={narrow ? "column" : "row"}
              label="conversation body"
            >
              <Panel
                className={cx("col gap-1 bg-raised", narrow ? "w-full" : "w-20")}
                label="threads"
              >
                <Text className="fg-muted" text="Threads" />
                <Button className="p-0" bindings={[productBinding]} label="Product thread">
                  Product
                </Button>
                <Button className="p-0" bindings={[supportBinding]} label="Support thread">
                  Support
                </Button>
              </Panel>
              <Panel className={cx("col grow gap-1")} label="thread detail">
                <Text className="fg-accent bold" text={state.threadId} />
                <Stack className={cx("row gap-1")} direction="row" label="message pages">
                  {timeline.snapshot.canScrollUp && (
                    <Button className="p-0" bindings={[olderBinding]} label="older messages">
                      Older
                    </Button>
                  )}
                  <Button
                    className="p-0"
                    bindings={[latestBinding]}
                    label={state.pending > 0 ? `new messages ${state.pending}` : "latest messages"}
                  >
                    {state.pending > 0 ? `New (${state.pending})` : "Latest"}
                  </Button>
                </Stack>
                <ScrollArea
                  id={TIMELINE_ID}
                  className={cx("col grow overflow-scroll")}
                  controller={timeline}
                  followEnd
                  style={{
                    layout: { height: { kind: "cells", value: timeline.snapshot.viewportSize } },
                  }}
                  label="messages"
                  {...(measured === null
                    ? {}
                    : { measuredScroll: { controller: timeline, ...measured } })}
                >
                  {state.messages.map((message) => (
                    <Text
                      key={String(message.id)}
                      id={message.id}
                      text={`${message.role === "assistant" ? "A" : "You"}: ${message.content}`}
                    />
                  ))}
                </ScrollArea>
              </Panel>
            </Stack>
            <Composer
              className={cx("w-full h-3 bg-surface border-border")}
              columns={columns}
              height={2}
              label="message composer"
              placeholder="Ask a question"
              showCancel={false}
              submitCommandId="chat.send"
              cancelCommandId="chat.cancel"
            />
          </Panel>
        </Panel>
      </Panel>
      <ToastStack
        columns={columns}
        items={[{ id: "saved", message: "Draft saved", tone: "success", dismissible: false }]}
        label="notifications"
      />
    </AppShell>
  );
}
```

`followEnd` opts this ScrollArea into stick-to-bottom: while it is scrolled to
the end, growing content keeps the newest message in view. ScrollArea defaults
to `followEnd={false}`, like a browser, so documents and forms keep their
`offsetRow` (default 0) as content fills; only chat and log views opt in.

The timeline keeps at most 64 stable message children in an explicitly sized
viewport. The controller tracks the page size and offset; it does not set the
ScrollArea's layout height. `Older` scrolls one
controller page without replacing those children, so the visible message
anchor remains in the scene. `Latest` is always available to return to the
tail. Off-tail appends keep the current messages and offset unchanged; the
button reports pending messages and loads the latest bounded history when
activated.
`measuredScrollFor(id)` returns geometry from the last applied commit for
that decimal `ScrollArea.id`, or `null` before a match; it never exposes a
private native session handle. Preserve message IDs and make follow/history
decisions from that applied geometry. Replace the example's bounded recent
cache with durable paging for longer-lived conversations. See the
[ScrollArea reference](../reference/components/scroll-area.md) and
[facade reference](../reference/facade.md).

The stage uses `w-72` only when the viewport has room. Below 80 columns the
thread list stacks above its detail, so both remain reachable at 20 columns;
`ScrollArea` keeps keyboard and wheel scrolling. `AppShell` owns the
measured canvas, and `ToastStack` remains an independent notification surface.
Compact navigation and page controls leave room for all eight message rows and
the composer in 24 rows. The static status toast has no dismiss action; a
controlled notification queue should register its dismissal command.

## Share commands across keyboard and pointer input

`Composer` publishes `chat.send` and its editor routes `Control+Enter` through
the same command as pointer activation on the send control.
The enabled Send button is also reachable with `Tab`; `Enter` and `Space`
activate its registered submission command without rewriting the draft.
Clicking Send leaves focus in the editor. Loading or disabled Send controls do
not accept submission.
Pass `submitKeyboardRoutes` to replace the editor's submit keys. Omit it to keep
`Control+Enter`; `[{ keys: ["Enter"] }]` sends on `Enter` and leaves
`Shift+Enter` as a newline; `[]` removes keyboard submission from the editor
while the Send button still works. Each route object is an alternative, and the
keys inside one route form a sequence. Pasted text is never a submit route.
Thread selection, timeline scrolling, and page actions use registered
commands with keyboard and pointer routes. Register those IDs once in the app's
public `actions` map (the recipe exports `CHAT_ACTIONS` as a starting point);
do not put callbacks in view code. See the
[navigation and overlays recipe](navigation-overlays.md) and the
[facade reference](../reference/facade.md) for command registration.

## Own the draft and its lifecycle

Use `value` when the application owns the draft and will render a new value
after each edit. Use a `TextInputController` when the composer should retain
the draft, caret, selection, focus, and undo state. If both are supplied, the
controller snapshot is the editor value. `Composer` only emits commands; the
application reads and updates the draft and owns loading, error, success, and
cancel transitions:

```tsx
import { Composer } from "@sytui/react";
import { TextInputController, type ComposerStatus } from "sytui/ui";

type ComposerWork = (draft: string, signal: AbortSignal) => Promise<void>;

export function createComposerExample(
  sendMessage: ComposerWork = async (_draft, _signal): Promise<void> => undefined,
) {
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  const state: {
    status: ComposerStatus;
    statusMessage: string | undefined;
    error: string | undefined;
  } = { status: "idle", statusMessage: undefined, error: undefined };
  let generation = 0;
  let activeRequest: AbortController | undefined;

  const fail = (message: string): void => {
    state.status = "error";
    state.statusMessage = message;
    state.error = message;
  };
  const actions = {
    "chat.send": (): void => {
      const draft = controller.snapshot.value;
      if (draft.trim().length === 0) {
        fail("write a message before sending");
        return;
      }
      activeRequest?.abort();
      const request = new AbortController();
      activeRequest = request;
      const requestGeneration = ++generation;
      state.status = "loading";
      state.statusMessage = "sending...";
      state.error = undefined;
      let work: Promise<void>;
      try {
        work = sendMessage(draft, request.signal);
      } catch (cause: unknown) {
        work = Promise.reject(cause);
      }
      void work.then(
        () => {
          if (request.signal.aborted || requestGeneration !== generation) return;
          activeRequest = undefined;
          state.status = "success";
          state.statusMessage = "sent";
          state.error = undefined;
          controller.setValue("");
        },
        (cause: unknown) => {
          if (request.signal.aborted || requestGeneration !== generation) return;
          activeRequest = undefined;
          fail(cause instanceof Error ? cause.message : "request failed");
        },
      );
    },
    "chat.cancel": (): void => {
      generation += 1;
      activeRequest?.abort();
      activeRequest = undefined;
      state.status = "idle";
      state.statusMessage = "cancelled";
      state.error = undefined;
      controller.setValue("");
    },
  };
  const view = () => (
    <Composer
      columns={80}
      controller={controller}
      showCancel={true}
      submitCommandId="chat.send"
      cancelCommandId="chat.cancel"
      status={state.status}
      {...(state.statusMessage === undefined ? {} : { statusMessage: state.statusMessage })}
      {...(state.error === undefined ? {} : { error: state.error })}
    />
  );
  const dispose = (): void => {
    generation += 1;
    activeRequest?.abort();
    activeRequest = undefined;
    controller.dispose();
  };

  return { controller, state, actions, view, dispose };
}
```

The defaults are `composer.submit` and `composer.cancel`; set
`submitCommandId` and `cancelCommandId` when the host uses custom IDs, as in
the example. `Control+Enter` (or your `submitKeyboardRoutes`) and the send button share the submit ID. While
loading, submit is disabled and the stop button plus `Escape` use the cancel
ID; the cancel handler must set loading back to idle and may keep or clear the
draft. The injected `sendMessage` receives the draft and an `AbortSignal`; it
should pass that signal to its request. The generation guard also ignores a
late completion from work that does not honor abort. A resolved request shows
success and clears the draft; a rejected request shows an error. Call
`dispose()` when the chat workflow closes.

## Check the four terminal widths

Render the same `WebsiteChat` view at 120, 80, 40, and 20 columns. Assert
semantic names and bounded frame dimensions, not pixel positions or escape
sequences:

Keep the primary path className-first. If a host must integrate a measured
terminal protocol or a custom surface, use the documented advanced escape
hatch only at that boundary; do not replace this layout with raw ANSI or cell
arithmetic. For the styling vocabulary, see [themes and utilities](themes-utilities.md).
