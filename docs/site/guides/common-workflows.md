# Common workflows

Start with the task, copy the smallest recipe, then follow the linked guide
when the workflow needs more detail. These examples use the public `sytui` and
`sytui/ui` entry points; they do not replace the API reference.

| If you need to...                                           | Start here                                                     | Read next                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| collect input, validate it, and show a useful no-data state | [Form and empty-state recipe](#form-validation-and-empty-data) | [Forms and editor](forms-editor.md), [`sytui/ui` catalogue](../reference/ui.md)                 |
| render controls from action data                            | [Mapped button recipe](#mapped-button-controls)                | [`Button` reference](../reference/components/button.md)                                         |
| send one command from a key, a control, or code             | [Command routing recipe](#one-command-from-keymap-to-action)   | [Lifecycle and actions](../concepts/lifecycle.md), [facade reference](../reference/facade.md)   |
| diagnose a startup or native-runtime failure                | [Node 22 startup recipe](#node-22-startup-and-runtime-checks)  | [stability matrix](../reference/stability.md), [troubleshooting](../support/troubleshooting.md) |

## Form validation and empty data

Keep validation and persistence in the action. Use `Form`'s default submit
button for the ordinary case by setting `submitCommandId` and `submitLabel`;
pass `submit` when the form needs a replacement control with its own command
ID. Keep an `EmptyState` visible rather than leaving a data surface blank.

```tsx
/** @jsxImportSource sytui */

import { createAppSource, createInputRef, runApp } from "sytui";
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

type SearchState = Readonly<{
  readonly error: string | undefined;
  readonly results: readonly string[];
}>;

const controller = new TextInputController({ maxLength: 80 });
const inputRef = createInputRef(controller);
const source = createAppSource<SearchState>({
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

try {
  await runApp({ source, actions });
} finally {
  controller.dispose();
}
```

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
/** @jsxImportSource sytui */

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
/** @jsxImportSource sytui */

import { compileKeymap, createApp, staticSource } from "sytui";
import { Button } from "sytui/ui";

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
const app = createApp({
  source: staticSource(
    <Button commandId="build.run" label="Run build">
      Run
    </Button>,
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
