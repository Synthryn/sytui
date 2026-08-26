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
import { Input, Panel, Text } from "sytui/ui";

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
// @ts-expect-error Public class lists reject unknown trailing utility tokens.
const unknownClassName: SytuiStyleClassName = "col gap-1 not-a-utility";
const strictThemeInput: ThemeProviderCompileInput<typeof theme> = {
  recipe: "card",
  utilities: "card fg-text",
};
// @ts-expect-error Public theme recipes reject names absent from the literal theme.
const unknownRecipeInput: ThemeProviderCompileInput<typeof theme> = { recipe: "missing" };
const unknownUtilityInput: ThemeProviderCompileInput<typeof theme> = {
  // @ts-expect-error Public theme utilities reject unknown literal tokens.
  utilities: "card not-a-utility",
};
provider.compile(strictThemeInput);
void strictClassName;
void unknownClassName;
void unknownRecipeInput;
void unknownUtilityInput;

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

// @ts-expect-error Public components reject unknown utility tokens in literals.
const InvalidPanel = () => <Panel className="col gap-1 not-a-utility" />;
void InvalidPanel;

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
