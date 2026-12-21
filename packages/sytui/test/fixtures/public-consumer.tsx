/** @jsxImportSource @synthryn/sytui */
import type { ReactElement } from "react";
import {
  Button,
  Input,
  TextField,
  createThemeCompiler,
  cx,
  defineTheme,
  type SytuiStyleClassName,
} from "@synthryn/sytui";

type Action = Readonly<{ id: string; label: string; run: () => void }>;
const actions: readonly Action[] = [
  { id: "build", label: "Run build", run: () => undefined },
  { id: "test", label: "Run tests", run: () => undefined },
];

const MappedActions = () => (
  <div aria-label="actions" className="flex-col gap-1">
    {actions.map(({ id, label, run }) => (
      <Button key={id} id={id} onPress={run}>
        {label}
      </Button>
    ))}
  </div>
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
// Every public theme must declare the accent semantic token.
const incompleteThemeRejected: { tokens: typeof incompleteTokens } extends Pick<
  Parameters<typeof defineTheme>[0],
  "tokens"
>
  ? never
  : true = true;
void incompleteThemeRejected;
void createThemeCompiler(theme).resolve();
const strictClassName: SytuiStyleClassName = "col gap-1";
const arbitraryClassName: SytuiStyleClassName = "col gap-1 not-a-utility";
const dynamicClassName = ["col", "gap-1", "not-a-utility"].join(" ");
void strictClassName;
void arbitraryClassName;
void dynamicClassName;

interface ArrowInputProps {
  readonly value: string;
}

export const ArrowInput = ({ value }: ArrowInputProps): ReactElement => (
  <div className={cx("flex-col", "gap-1", "bg-surface")}>
    <span>Arrow input</span>
    <TextField aria-label="Arrow input" value={value}>
      <Input placeholder="Use the arrow keys" />
    </TextField>
  </div>
);

const ArbitraryPanel = () => <div className={dynamicClassName} />;
void ArbitraryPanel;
