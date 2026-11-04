# Common workflows

Start with the task, copy the smallest recipe, then follow the linked guide
when the workflow needs more detail. These examples use the public `sytui` and
`sytui/ui` entry points; they do not replace the API reference.

| If you need to...                                           | Start here                                                     | Read next                                                                                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| collect input, validate it, and show a useful no-data state | [Form and empty-state recipe](#form-validation-and-empty-data) | [Forms and editor](forms-editor.md), [`sytui/ui` catalogue](../reference/ui.md)                                                                            |
| render controls from action data                            | [Mapped button recipe](#mapped-button-controls)                | [`Button` reference](../reference/components/button.md)                                                                                                    |
| send one command from a key, a control, or code             | [Command routing recipe](#one-command-from-keymap-to-action)   | [Lifecycle and actions](../concepts/lifecycle.md), [facade reference](../reference/facade.md)                                                              |
| review a pull request and post a comment safely             | [Pull-request review recipe](#review-a-pull-request)           | [`Diff`](../reference/components/diff.md), [`Markdown`](../reference/components/markdown.md), [`ConfirmDialog`](../reference/components/confirm-dialog.md) |
| diagnose a startup or native-runtime failure                | [Node 22 startup recipe](#node-22-startup-and-runtime-checks)  | [stability matrix](../reference/stability.md), [troubleshooting](../support/troubleshooting.md)                                                            |

## Form validation and empty data

Keep validation and persistence in the action. Use `Form`'s default submit
button for the ordinary case by setting `submitCommandId` and `submitLabel`;
pass `submit` when the form needs a replacement control with its own command
ID. Keep an `EmptyState` visible rather than leaving a data surface blank.

The command-routing recipe is a React app (`jsxImportSource: "@sytui/react"`; see
[Build your first app](../getting-started/first-app.md#project-jsx-configuration)).
The form, mapped-button and review recipes build native `NativeScreenSource` screens with
`jsxImportSource: "sytui"`; embed them in a React app with `NativeSource`.

```tsx
import { createInputRef } from "sytui";
import {
  Button,
  EmptyState,
  Form,
  FormField,
  Input,
  Panel,
  Text,
  TextInputController,
} from "sytui/ui";
import type { NativeScreenSource, RenderContext, UIElement } from "sytui";

function createStateSource<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context?: RenderContext) => UIElement;
}) {
  let state = options.initialState;
  const listeners = new Set<() => void>();
  const source: NativeScreenSource<State> & {
    setState(next: State): void;
    updateState(update: (current: State) => State): void;
  } = {
    getSnapshot: () => state,
    render: options.render,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next) {
      state = next;
      for (const listener of listeners) listener();
    },
    updateState: (update) => source.setState(update(state)),
    dispose: () => listeners.clear(),
  };
  return source;
}

type SearchState = Readonly<{
  readonly error: string | undefined;
  readonly results: readonly string[];
}>;

const controller = new TextInputController({ maxLength: 80 });
const inputRef = createInputRef(controller);
const source = createStateSource<SearchState>({
  initialState: { error: undefined, results: [] },
  render: (state) => (
    <Panel label="search">
      <Form
        label="Search"
        invalid={state.error !== undefined}
        {...(state.error === undefined ? {} : { error: state.error })}
        submit={
          <Button commandId="search.submit" label="Search">
            Search
          </Button>
        }
      >
        <FormField label="query" required>
          {inputRef.attach(<Input controller={controller} label="query" />)}
        </FormField>
      </Form>
      {state.results.length === 0 ? (
        <EmptyState label="results" message="No results yet." />
      ) : (
        <Text text={state.results.join(", ")} />
      )}
    </Panel>
  ),
});

const actions = {
  "search.submit": (): void => {
    const query = controller.snapshot.value.trim();
    source.updateState((state) =>
      query.length === 0
        ? { ...state, error: "Enter a query." }
        : { error: undefined, results: [query] },
    );
  },
};

// Host `source` with `createReactApp` (see the note below) and call
// `controller.dispose()` after the app closes.
export { actions, controller, source };
```

Host the source in a React app by embedding it with `NativeSource` from
`@sytui/react`: `createReactApp({ element: createElement(NativeSource, { source }),
actions })`. The source stays caller-owned: dispose it, and any controller it
uses, after `app.close()`.

The replacement `submit` control still emits `search.submit`; the action owns
validation, loading, persistence, and error state. For retained caret, undo,
and selection behavior, keep the controller caller-owned and dispose it when
the workflow closes. See [Forms and editor](forms-editor.md) for the longer
controller recipe.

## Mapped button controls

Give each mapped `Button` a stable `id` and render its changing text with a
`Text` child. Use `id` for retained SyTUI identity rather than adding a
React-style `key` to the catalogue component; `key` can trigger a confusing
`children: never` type error at this generic JSX boundary. Keep the command ID
on the button so its normal keyboard and pointer routes remain paired.

```tsx
import type { UIElement } from "sytui";
import { Button, Panel, Text } from "sytui/ui";

type Action = Readonly<{ id: string; label: string; commandId: string }>;
const actions: readonly Action[] = [
  { id: "build", label: "Run build", commandId: "build.run" },
  { id: "test", label: "Run tests", commandId: "test.run" },
];

const ActionList = (): UIElement => (
  <Panel label="actions">
    {actions.map(({ id, label, commandId }) => (
      <Button id={id} commandId={commandId} label={label}>
        <Text text={label} />
      </Button>
    ))}
  </Panel>
);
```

## One command from keymap to action

Give a command one stable ID. Register its keyboard route in the application
keymap, use that ID on a UI control, handle it once in `actions`, and observe
the same invocation with `onCommand` when telemetry or logging is needed.
`dispatchAsync` is the programmatic input path; it preserves the same routing
and action behavior as terminal input.

```tsx
import { compileKeymap, createReactApp } from "sytui";
import { Button } from "@sytui/react";

const keymapResult = compileKeymap([
  {
    id: "build.run",
    title: "run build",
    source: "application",
    keys: "b",
  },
]);
if (!keymapResult.ok) throw new Error(keymapResult.error.code);

const observedCommands: string[] = [];
const app = createReactApp({
  element: (
    <Button commandId="build.run" label="Run build">
      Run
    </Button>
  ),
  keymap: keymapResult.value,
  actions: {
    "build.run": (): void => undefined,
  },
  interactionOptions: {
    onCommand: (invocation): void => {
      observedCommands.push(invocation.commandId);
    },
  },
});

try {
  await app.start();
  const result = await app.interaction.dispatchAsync({
    type: "key",
    key: "b",
    modifiers: [],
    routeGeneration: "1",
  });
  if (!result.ok) throw new Error(result.error.code);
} finally {
  await app.dispose();
}
```

Do not add a component-local callback or a second keyboard route. The
[lifecycle guide](../concepts/lifecycle.md) explains the shared command
registry, and the [facade reference](../reference/facade.md) lists the
caller-owned lifecycle choices.

## Review a pull request

Use `List` item IDs for changed-file navigation, a populated unified `Diff` for
the selected file, and `Markdown` for the review summary. Keep the full thread
in one detail view; `RichTextBlocks` wraps it by terminal cells, including at
20 columns. Opening the confirmation does not post: Cancel leaves the editor
draft intact, and only Confirm copies that draft into submitted state.

```tsx
import { createInputRef } from "sytui";
import type { UIElement } from "sytui";
import {
  Button,
  ConfirmDialog,
  Diff,
  Input,
  List,
  Markdown,
  Panel,
  RichTextBlocks,
  Stack,
  Text,
  TextInputController,
} from "sytui/ui";
import type { NativeScreenSource, RenderContext } from "sytui";

function createStateSource<State>(options: {
  readonly initialState: State;
  readonly render: (state: State, context?: RenderContext) => UIElement;
}) {
  let state = options.initialState;
  const listeners = new Set<() => void>();
  const source: NativeScreenSource<State> & {
    setState(next: State): void;
    updateState(update: (current: State) => State): void;
  } = {
    getSnapshot: () => state,
    render: options.render,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next) {
      state = next;
      for (const listener of listeners) listener();
    },
    updateState: (update) => source.setState(update(state)),
    dispose: () => listeners.clear(),
  };
  return source;
}

type ReviewState = Readonly<{
  readonly selectedFile: "src/review.ts" | "src/parser.ts";
  readonly threadOpen: boolean;
  readonly confirmationOpen: boolean;
  readonly postedComment: string | undefined;
}>;

const reviewComment = [
  "Keep null",
  "guard before",
  "reading.",
  "Old servers",
  "may omit it;",
  "add regression",
  "test.",
].join("\n");
const draft = new TextInputController({
  value: "Could we add a missing-field test?",
  multiline: true,
  maxLength: 280,
});
const draftRef = createInputRef(draft);

function ReviewScreen(state: ReviewState, columns: number): UIElement {
  const narrow = columns < 40;
  const patch =
    state.selectedFile === "src/review.ts"
      ? "diff --git a/src/review.ts b/src/review.ts\n--- a/src/review.ts\n+++ b/src/review.ts\n@@ -4,2 +4,3 @@\n-  return result.value;\n+  if (result.value === undefined) return undefined;\n+  return result.value;"
      : "diff --git a/src/parser.ts b/src/parser.ts\n--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -8,1 +8,2 @@\n   const value = parse(input);\n+  if (value === null) return undefined;";

  return (
    <Panel label="pull request review">
      <Stack direction={narrow ? "column" : "row"} gap={1}>
        {!(narrow && state.threadOpen) && (
          <Panel
            label="changed files"
            {...(narrow ? {} : { style: { layout: { width: { kind: "cells", value: 22 } } } })}
          >
            <List
              label="changed files"
              selectedId={state.selectedFile}
              items={[
                { id: "src/review.ts", label: "src/review.ts", commandId: "review.file.review" },
                { id: "src/parser.ts", label: "src/parser.ts", commandId: "review.file.parser" },
              ]}
            />
          </Panel>
        )}
        <Panel label={state.threadOpen ? "review thread" : "selected change"}>
          {state.threadOpen ? (
            <Stack direction="column" gap={1}>
              <Text
                text={narrow ? "review.ts · L12" : `${state.selectedFile} · L12`}
                tone="muted"
              />
              <RichTextBlocks
                label="review thread"
                columns={columns}
                blocks={[{ kind: "paragraph", text: reviewComment }]}
              />
              <Button commandId="review.thread.close" label="back to review">
                Back
              </Button>
            </Stack>
          ) : (
            <Stack direction="column" gap={1}>
              <Diff
                label={`${state.selectedFile} diff`}
                source={patch}
                mode="unified"
                columns={columns}
                maxLines={5}
              />
              <Markdown
                label="review summary"
                source={"## Review note\nKeep parsing failures visible before accepting the value."}
              />
              {state.selectedFile === "src/review.ts" && (
                <Button commandId="review.thread.open" label="open review thread">
                  Thread
                </Button>
              )}
              {draftRef.attach(<Input controller={draft} label="Reply draft" multiline />)}
              <Button id="review-post" commandId="review.post.open" label="post comment">
                Post comment
              </Button>
              {state.postedComment !== undefined && (
                <Text text={`Posted: ${state.postedComment}`} tone="success" />
              )}
              <ConfirmDialog
                open={state.confirmationOpen}
                label="post review comment"
                title="Post this comment?"
                message="The draft will be added to this review."
                severity="reversible"
                columns={columns}
                invokerId="review-post"
                confirmCommandId="review.post.confirm"
                cancelCommandId="review.post.cancel"
                defaultAction="cancel"
                confirmLabel="Post"
                cancelLabel="Keep editing"
              />
            </Stack>
          )}
        </Panel>
      </Stack>
    </Panel>
  );
}

const source = createStateSource<ReviewState>({
  initialState: {
    selectedFile: "src/review.ts",
    threadOpen: false,
    confirmationOpen: false,
    postedComment: undefined,
  },
  render: (state, context) => ReviewScreen(state, context?.viewport?.columns ?? 80),
});

const actions = {
  "review.file.review": (): void =>
    source.updateState((state) => ({ ...state, selectedFile: "src/review.ts", threadOpen: false })),
  "review.file.parser": (): void =>
    source.updateState((state) => ({ ...state, selectedFile: "src/parser.ts", threadOpen: false })),
  "review.thread.open": (): void => source.updateState((state) => ({ ...state, threadOpen: true })),
  "review.thread.close": (): void =>
    source.updateState((state) => ({ ...state, threadOpen: false })),
  "review.post.open": (): void =>
    source.updateState((state) => ({ ...state, confirmationOpen: true })),
  "review.post.cancel": (): void =>
    source.updateState((state) => ({ ...state, confirmationOpen: false })),
  "review.post.confirm": (): void => {
    const comment = draft.snapshot.value.trim();
    if (comment.length > 0) {
      source.updateState((state) => ({
        ...state,
        confirmationOpen: false,
        postedComment: comment,
      }));
    }
  },
};

export { actions, draft, source };
```

`List` uses flat `ListItem` records with `id`, `label`, and `commandId`; no
tree-only data shape is required. `defaultAction="cancel"` selects the safe
action. Embed `source` with `NativeSource` in `createReactApp({ element, actions })`
at the application boundary, and dispose `source` and `draft` after the app
closes.

## Node 22 startup and runtime checks

Node `>=22.22.1 <23` is the supported range. Node `22.22.1` is the minimum
because its `Intl.Segmenter` carries Unicode 17 data; CI also checks the corpus
on Node `22.23.2`. If the app fails before rendering, check the runtime and packed
native artifact before changing application code:

```sh
node --version
npm run build
npm --prefix packages/sytui run pack:check
npm --prefix packages/sytui-host-node run runtime:smoke:node
```

Use the first actionable `SYTUI_NATIVE_*` error code and its remedy. A
successful workspace import is not packed-consumer or native-artifact proof;
the [troubleshooting guide](../support/troubleshooting.md) maps each runtime
failure to a corrective check. For the complete support boundary, see the
[stability matrix](../reference/stability.md) and the [getting-started
requirements](../getting-started/index.md#requirements).
