/** @jsxImportSource sytui */

import {
  createApp,
  createAppSource,
  createThemeProvider,
  cx,
  defineTheme,
  type SytuiApp,
  type SytuiInputKeyEvent,
  type SytuiStyleClassName,
  type ThemeProviderCompileInput,
  type UIElement,
} from "sytui";
import { Button, Input, Panel, Text } from "sytui/ui";

type Action = Readonly<{ id: string; label: string; commandId: string }>;
const actions: readonly Action[] = [
  { id: "build", label: "Run build", commandId: "build.run" },
  { id: "test", label: "Run tests", commandId: "test.run" },
];

const MappedActions = () => (
  <Panel label="actions">
    {actions.map(({ id, label, commandId }) => (
      <Button id={id} commandId={commandId} label={label}>
        <Text text={label} />
      </Button>
    ))}
  </Panel>
);
void MappedActions;

const theme = defineTheme({
  id: "public-consumer-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { surface: "black", text: "white" },
  utilityAliases: { card: "col gap-1 bg-surface" },
  recipes: { card: { base: { layout: { direction: "column" } } } },
  glyphs: {},
});
const provider = createThemeProvider(theme);
const strictClassName: SytuiStyleClassName = "col gap-1";
const arbitraryClassName: SytuiStyleClassName = "col gap-1 not-a-utility";
const dynamicClassName = ["col", "gap-1", "not-a-utility"].join(" ");
const strictThemeInput: ThemeProviderCompileInput<typeof theme> = {
  recipe: "card",
  utilities: "card fg-text",
};
// @ts-expect-error Public theme recipes reject names absent from the literal theme.
const unknownRecipeInput: ThemeProviderCompileInput<typeof theme> = { recipe: "missing" };
const arbitraryUtilityInput: ThemeProviderCompileInput<typeof theme> = {
  utilities: dynamicClassName,
};
provider.compile(strictThemeInput);
void strictClassName;
void arbitraryClassName;
void dynamicClassName;
void unknownRecipeInput;
void arbitraryUtilityInput;

interface ArrowInputProps {
  readonly value: string;
}

const ArrowInput = ({ value }: ArrowInputProps): UIElement => (
  <Panel className={cx("col", "gap-1", "bg-surface")}>
    <Text text="Arrow input" />
    <Input
      id={101n}
      value={value}
      placeholder="Use the arrow keys"
      style={{ interaction: { focusable: true } }}
    />
  </Panel>
);

const ArbitraryPanel = () => <Panel className={dynamicClassName} />;
void ArbitraryPanel;

export interface PublicConsumerApp {
  readonly app: SytuiApp<Readonly<{ readonly value: string }>>;
  readonly source: ReturnType<typeof createAppSource<Readonly<{ readonly value: string }>>>;
  readonly lastKey: () => SytuiInputKeyEvent | null;
}

export function createPublicConsumerApp(): PublicConsumerApp {
  const source = createAppSource({
    initialState: { value: "ready" },
    render: (state) => <ArrowInput value={state.value} />,
  });
  let receivedKey: SytuiInputKeyEvent | null = null;
  const app = createApp({
    source,
    interactionOptions: {
      onKey: (event) => {
        receivedKey = event;
        return event.key.startsWith("Arrow");
      },
    },
  });
  return {
    app,
    source,
    lastKey: () => receivedKey,
  };
}
