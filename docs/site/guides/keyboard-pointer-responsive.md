# Keyboard, pointer, and responsive styling

Give an action one semantic command ID. Register its keyboard and pointer
routes in the application keymap, then give the control that same ID. Keep
visual customization on the component: bounded `className` utilities cover
the surface, typed `partStyles` cover named parts, and a theme supplies
semantic token values.
Start from `UI_THEME_PRESETS.dark` and override its tokens so native components
keep their semantic roles.

These TSX examples build native `NativeScreenSource` screens and require project-level
`jsxImportSource: "sytui"`. Host a source in a React app with `NativeSource`; see
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { compileKeymap, defineTheme } from "sytui";
import type { UIElement, UIViewport } from "sytui";
import {
  Button,
  Panel,
  Stack,
  Text,
  UI_THEME_PRESETS,
  type ButtonPartStyles,
  withResponsiveStyle,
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

type BuildState = Readonly<{ runs: number }>;

const fallbackViewport = { columns: 80, rows: 24 } as const;

const preset = UI_THEME_PRESETS.dark;
const theme = defineTheme({
  ...preset,
  id: "build-console",
  tokens: {
    ...preset.tokens,
    surface: "#101827",
    text: "#f8fafc",
    muted: "#94a3b8",
    brand: "#22d3ee",
    focus: "#fbbf24",
    selection: "#164e63",
    border: "#334155",
  },
});

const buttonParts = (viewport: UIViewport): ButtonPartStyles => ({
  root: {
    className:
      "mouse:hover:inverse focus:underline active:inverse active:underline disabled:dim disabled:fg-muted",
    style: withResponsiveStyle(undefined, viewport),
  },
  content: { className: "fg-accent bold" },
});

export function BuildScreen(state: BuildState, viewport: UIViewport = fallbackViewport): UIElement {
  const narrow = viewport.columns < 40;
  return (
    <Panel
      label="build console"
      className="col gap-1 bg-surface border-border @narrow:p-0 @wide:p-1"
      style={withResponsiveStyle(undefined, viewport)}
    >
      <Text className="fg-accent bold" text="Build console" />
      <Text className="fg-muted" text={narrow ? "narrow terminal" : `${state.runs} builds run`} />
      <Stack direction={narrow ? "column" : "row"} className="gap-1">
        <Button
          className="@narrow:w-full @wide:w-24"
          commandId="build.run"
          disabled={state.runs >= 3}
          label="run build"
          partStyles={buttonParts(viewport)}
        >
          {narrow ? "Run" : "Run build"}
        </Button>
      </Stack>
    </Panel>
  );
}

const source = createStateSource<BuildState>({
  initialState: { runs: 0 },
  render: (state, context) => BuildScreen(state, context?.viewport ?? fallbackViewport),
});

const runBuild = (): void => {
  source.updateState((state) => (state.runs >= 3 ? state : { runs: state.runs + 1 }));
};

const keymapResult = compileKeymap([
  {
    id: "build.run",
    title: "run build",
    source: "application",
    keys: "Control+B",
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  },
]);
if (!keymapResult.ok) throw new Error(keymapResult.error.code);

export const appOptions = {
  keymap: keymapResult.value,
  theme,
  actions: {
    "build.run": runBuild,
  },
};
```

`Control+B` and primary-pointer activation both invoke `build.run`; the
`actions` entry is the only application handler. `runBuild` guards the same
three-run boundary as `disabled`, so the global shortcut cannot bypass the
disabled button. The `Button` publishes its focusable target and default
Enter/Space plus primary-activate bindings, while the keymap adds the
application shortcut. Do not add a component-local callback or a second
pointer handler. Start the app at the process boundary with
`createReactApp({ element: createElement(NativeSource, { source }), ...appOptions })`
from `sytui` and `@sytui/react`, run it, and close it in `finally`.

A control that should be reachable with `Tab` but must not take focus from an
editor when clicked sets `style.interaction.pointerFocus: false` alongside
`focusable: true`. Pointer activation still invokes its command; focus stays
on the nearest pointer-focusable ancestor or where it was. `Composer` uses
this for Send and Cancel, so typing continues after a click. The option is
read only from the element's own `style.interaction`; variants, theme recipes
and utility classes do not accept it.

## Style the surface without breaking the contract

`className` is a bounded terminal utility vocabulary, not browser CSS. The
`@narrow:` and `@wide:` variants above are evaluated against the live
terminal-cell viewport supplied by `withResponsiveStyle`. The root keeps a
small gap and switches padding; the button fills the available width below 40
columns and uses a 24-cell width above it. At 20 columns, the button label is
shortened to `Run`, while its accessible label remains `run build`.

`ButtonPartStyles` makes `root` and `content` the only valid part keys. The
root's `mouse:hover:inverse` cue requires pointer capability; it does not
imply focus. `focus:underline` marks focus from any input modality, while
`active:inverse active:underline` marks the press itself. `disabled:dim
disabled:fg-muted` keeps the three-run limit legible and removes activation.
Catalogue style precedence is default recipe, caller `className`, typed
`style`, then the most-specific `partStyles` override. In a no-color host,
inverse, underline, and dim remain observable; `fg-muted` lowers to the
terminal default rather than supplying a color cue.

Validate the same view at 20, 40, and 80 columns. The cookbook contract
compiles this snippet against the public packages and renders the narrow form;
run it with `node --test scripts/docs-cookbook.test.mjs`, then use
`npm run docs:check` for the strict site build and link check.

## Drag a public app item with a keyboard equivalent

Bind each row to one semantic command with `drag` and arrow-key routes. The
command's `nodeId` identifies the source row on press, motion, release, and
cancel; pointer coordinates change while the captured source stays the same.
Resolve a drop target from the app's public `hitRegions`, then pass explicit
domain IDs to `OutlineController`. `cancel` clears the pending drag without
reordering; SyTUI emits it when resize or a change to the captured target's
eligibility invalidates capture, including clipping, overlays, disabling, and
unmounting. A drop outside an enabled row is rejected without changing items.

```tsx
import { type SytuiActionHandlers, type SytuiApp } from "sytui";
import { Button, createActionBinding, OutlineController, Panel, Text } from "sytui/ui";
import type { SytuiHitRegion, UIElement } from "sytui";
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

type BoardState = Readonly<{
  items: readonly Readonly<{ id: string; label: string }>[];
  status: string;
}>;

const outline = new OutlineController({
  items: [
    { id: "alpha", label: "alpha" },
    { id: "beta", label: "beta" },
  ],
});
const nodeIds = new Map<string, bigint>([
  ["alpha", 21n],
  ["beta", 22n],
]);
const itemIds = new Map<string, string>([
  ["21", "alpha"],
  ["22", "beta"],
]);
let app: SytuiApp<unknown> | undefined;
let drag: Readonly<{ itemId: string; pointerId: number }> | null = null;

const source = createStateSource<BoardState>({
  initialState: { items: outline.snapshot.items, status: "Ready" },
  render: (state, context): UIElement => {
    const narrow = (context?.viewport ?? { columns: 80, rows: 24 }).columns < 40;
    const status = narrow
      ? state.status === "Ready" ||
        state.status === "Drop rejected" ||
        state.status === "Drag cancelled"
        ? state.status
        : state.status === "Moved alpha up" || state.status === "Moved beta up"
          ? "Moved up"
          : state.status === "Moved alpha down" || state.status === "Moved beta down"
            ? "Moved down"
            : state.status.startsWith("Dropped ")
              ? "Drop accepted"
              : state.status
      : state.status;
    const instruction = narrow ? "Tab, Up/Down" : "Tab to focus; use Up/Down or drag";
    return (
      <Panel id={20n} label="task list" className="col gap-1">
        <Text text={instruction} />
        <Text text={`Order ${state.items.map((item) => item.id).join("/")}`} />
        <Text text={status} />
        {state.items.map((item) => {
          const nodeId = nodeIds.get(item.id);
          if (nodeId === undefined) return null;
          return (
            <Button
              id={nodeId}
              label={`move ${item.label}`}
              bindings={[
                createActionBinding({
                  actionId: nodeId + 100n,
                  commandId: "task.move",
                  title: `move ${item.label}`,
                  keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
                  pointerRoutes: [{ gesture: "drag", button: "primary" }],
                }),
              ]}
            >
              {item.label}
            </Button>
          );
        })}
      </Panel>
    );
  },
});

function publish(result: ReturnType<typeof outline.dispatch>, status: string): void {
  if (!result.ok) {
    source.updateState((state) => ({ ...state, status: "Drop rejected" }));
    return;
  }
  source.updateState((state) => ({
    ...state,
    items: result.value.snapshot.items,
    status,
  }));
}

function contains(rect: SytuiHitRegion["rect"], x: number, y: number): boolean {
  return (
    x >= rect.column && x < rect.column + rect.width && y >= rect.row && y < rect.row + rect.height
  );
}

function itemAt(x: number, y: number): string | undefined {
  const regions = app?.interaction.artifacts?.hitRegions;
  if (regions === undefined) return undefined;
  let top: SytuiHitRegion | undefined;
  for (const region of regions) {
    if (
      !region.visible ||
      region.pointerEvents === "none" ||
      !contains(region.rect, x, y) ||
      (region.clipRect != null && !contains(region.clipRect, x, y))
    )
      continue;
    if (top === undefined || region.paintOrder >= top.paintOrder) top = region;
  }
  if (top === undefined || top.disabled === true) return undefined;
  return itemIds.get(top.targetId.toString()) ?? itemIds.get(top.ownerId.toString());
}

function moveByKeyboard(itemId: string, key: string): void {
  const items = outline.snapshot.items;
  const index = items.findIndex((item) => item.id === itemId);
  const direction =
    key === "ArrowUp" || key === "up" ? -1 : key === "ArrowDown" || key === "down" ? 1 : 0;
  const target = direction === 0 ? undefined : items[index + direction];
  if (index < 0 || target === undefined) return;
  const position = direction < 0 ? "before" : "after";
  const result = outline.dispatch({
    kind: "command",
    commandId: "outline.reorder",
    sourceId: itemId,
    targetId: target.id,
    dropPosition: position,
  });
  publish(result, `Moved ${itemId} ${direction < 0 ? "up" : "down"}`);
}

const actions: SytuiActionHandlers = {
  "task.move": (context): void => {
    const pointer = context.pointer;
    const pointerId = pointer?.pointerId ?? 0;
    if (pointer?.phase === "cancel") {
      if (drag?.pointerId !== pointerId) return;
      drag = null;
      publish(
        outline.dispatch({ kind: "pointer", gesture: "drag", phase: "cancel", pointerId }),
        "Drag cancelled",
      );
      return;
    }
    const itemId = itemIds.get(context.nodeId);
    if (itemId === undefined) return;
    if (context.inputRoute === "keyboard") {
      if (context.key !== undefined) moveByKeyboard(itemId, context.key);
      return;
    }
    if (pointer === undefined) return;
    if (pointer.phase === "press") {
      const result = outline.dispatch({
        kind: "pointer",
        gesture: "drag",
        phase: "press",
        pointerId,
        itemId,
      });
      if (result.ok) drag = { itemId, pointerId };
      publish(result, `Dragging ${itemId}`);
      return;
    }
    if (drag?.itemId !== itemId || drag.pointerId !== pointerId) return;
    if (pointer.phase !== "move" && pointer.phase !== "release") return;
    const targetId = itemAt(pointer.x, pointer.y);
    const result = outline.dispatch({
      kind: "pointer",
      gesture: "drag",
      phase: pointer.phase,
      pointerId,
      ...(targetId === undefined || targetId === itemId ? {} : { dropTargetId: targetId }),
      ...(pointer.phase === "release" ? { dropPosition: "before" as const } : {}),
    });
    if (pointer.phase === "move") return;
    drag = null;
    publish(
      result,
      targetId !== undefined && targetId !== itemId
        ? `Dropped ${itemId} before ${targetId}`
        : "Drop rejected",
    );
  },
};

export const board = {
  source,
  actions,
  /** Give the recipe the app that hosts `source`, for hit-region lookups. */
  bind(created: SytuiApp<unknown>): void {
    app = created;
  },
  dispose(): void {
    source.dispose();
    outline.dispose();
  },
};
```

The app's row IDs (`21n`, `22n`) map to domain IDs (`alpha`, `beta`); the
pointer route therefore keeps source identity distinct from the row under the
pointer. This flat-list recipe uses each row's committed hit region; for a
virtualized or transformed surface, use its own visible-row mapping rather
than guessing from raw coordinates. At 20 columns it shortens only the visible
status labels; the state retains the full result. Keep the app alive through the
drag and dispose it in `finally`. `interactionOptions.onMouse` is only a
fallback when no semantic pointer route matched, so it is not the drag handler
here.

The cookbook compiles this recipe under strict TypeScript. Create the app at the
process boundary with `createReactApp({ element: createElement(NativeSource, { source: board.source }), actions: board.actions })`,
call `board.bind(app)`, run it, then close the app and call `board.dispose()` in `finally`.
