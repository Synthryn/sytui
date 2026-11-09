/** @jsxImportSource @sytui/react */
import type { ReactElement } from "react";
import { Button, Input, Panel, Text } from "@sytui/react";
import { createHostedApp } from "sytui/_internal/host";
import {
  createThemeCompiler,
  cx,
  defineTheme,
  type SytuiApp,
  type SytuiInputKeyEvent,
  type SytuiStyleClassName,
  type ThemeCompilerCompileInput,
} from "sytui";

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
  tokens: {
    surface: "black",
    text: "white",
    canvas: "black",
    raised: "black",
    muted: "gray",
    heading: "white",
    accent: "cyan",
    focus: "cyan",
    selection: "cyan",
    border: "gray",
    success: "green",
    warning: "yellow",
    danger: "red",
  },
  utilityAliases: { card: "col gap-1 bg-surface" },
  recipes: { card: { base: { layout: { direction: "column" } } } },
  glyphs: {},
});
const { accent: omittedAccent, ...incompleteTokens } = theme.tokens;
void omittedAccent;
// @ts-expect-error Every public theme must declare the accent semantic token.
defineTheme({ ...theme, tokens: incompleteTokens });
const provider = createThemeCompiler(theme);
const strictClassName: SytuiStyleClassName = "col gap-1";
const arbitraryClassName: SytuiStyleClassName = "col gap-1 not-a-utility";
const dynamicClassName = ["col", "gap-1", "not-a-utility"].join(" ");
const strictThemeInput: ThemeCompilerCompileInput<typeof theme> = {
  recipe: "card",
  utilities: "card fg-text",
};
// @ts-expect-error Public theme recipes reject names absent from the literal theme.
const unknownRecipeInput: ThemeCompilerCompileInput<typeof theme> = { recipe: "missing" };
const arbitraryUtilityInput: ThemeCompilerCompileInput<typeof theme> = {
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

const ArrowInput = ({ value }: ArrowInputProps): ReactElement => (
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
  readonly app: SytuiApp<null>;
  readonly lastKey: () => SytuiInputKeyEvent | null;
}

export function createPublicConsumerApp(): PublicConsumerApp {
  let receivedKey: SytuiInputKeyEvent | null = null;
  const app = createHostedApp({
    element: <ArrowInput value="ready" />,
    interactionOptions: {
      onKey: (event) => {
        receivedKey = event;
        return event.key.startsWith("Arrow");
      },
    },
  });
  return {
    app,
    lastKey: () => receivedKey,
  };
}
