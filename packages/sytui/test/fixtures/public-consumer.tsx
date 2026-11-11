/** @jsxImportSource @sytui/react */
import type { ReactElement } from "react";
import { createHostedApp } from "sytui/_internal/host";
import {
  Button,
  Input,
  TextField,
  createThemeCompiler,
  cx,
  defineTheme,
  type SytuiApp,
  type SytuiInputKeyEvent,
  type SytuiStyleClassName,
  type ThemeCompilerCompileInput,
} from "sytui";

type Action = Readonly<{ id: string; label: string; run: () => void }>;
const actions: readonly Action[] = [
  { id: "build", label: "Run build", run: () => undefined },
  { id: "test", label: "Run tests", run: () => undefined },
];

const MappedActions = () => (
  <view aria-label="actions" className="flex-col gap-1">
    {actions.map(({ id, label, run }) => (
      <Button key={id} id={id} onPress={run}>
        {label}
      </Button>
    ))}
  </view>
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
  <view className={cx("flex-col", "gap-1", "bg-surface")}>
    <text>Arrow input</text>
    <TextField aria-label="Arrow input" value={value}>
      <Input placeholder="Use the arrow keys" />
    </TextField>
  </view>
);

const ArbitraryPanel = () => <view className={dynamicClassName} />;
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
