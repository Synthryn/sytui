# Keyboard, pointer, and responsive styling

Give an action one semantic command ID. Register its keyboard and pointer
routes in the application keymap, then give the control that same ID. Keep
visual customization on the component: bounded `className` utilities cover
the surface, typed `partStyles` cover named parts, and a theme supplies
semantic token values.
Start from `UI_THEME_PRESETS.dark` and override its tokens so native components
keep their semantic roles.

```tsx
/** @jsxImportSource sytui */

import { compileKeymap, createApp, createAppSource, defineTheme } from "sytui";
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

const source = createAppSource<BuildState>({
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

export const app = createApp({
  source,
  keymap: keymapResult.value,
  theme,
  actions: {
    "build.run": runBuild,
  },
});
```

`Control+B` and primary-pointer activation both invoke `build.run`; the
`actions` entry is the only application handler. `runBuild` guards the same
three-run boundary as `disabled`, so the global shortcut cannot bypass the
disabled button. The `Button` publishes its focusable target and default
Enter/Space plus primary-activate bindings, while the keymap adds the
application shortcut. Do not add a component-local callback or a second
pointer handler. Start `app` at the process boundary with `await app.run()` and
dispose it in `finally`.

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

Next: add an app-owned interaction assertion for the action before connecting a
remote build service.
