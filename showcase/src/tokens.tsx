import { useState, type ReactElement } from "react";
import {
  Button,
  ColorField,
  ColorPicker,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Tooltip,
  TooltipTrigger,
  componentThemeCss,
  useRenderContext,
} from "@synthryn/sytui";
import { THEME_INFO, TOKEN_NAMES, type TokenName, type TokenSet } from "./theme.ts";
import { pageWidth, type AppPageProps } from "./app-page.ts";
import { ROLE, Section, type Clipboard } from "./page.tsx";
import { ICON } from "./icons.ts";
import { IconLabel } from "./icon-label.tsx";

const PRESETS = ["#38bdf8", "#ef4444", "#f5a524", "#30a46c", "#8e4ec6", "#fafafa", "#71717a"];
/** The `@theme { ... }` block of `tokens`, ready for a Tailwind v4 stylesheet. */
export function themeBlock(tokens: TokenSet): string {
  return componentThemeCss(tokens);
}

/** The colour parts one `ColorPicker` shares: swatch, hex field and presets of the chosen token. */
function Editor(props: {
  token: TokenName;
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <ColorPicker
      value={props.value}
      onChange={(color) => props.onChange(color.toString("hex").toLowerCase())}
    >
      <div
        className="flex flex-col gap-[16px] flex-1 min-w-0"
        aria-label={props.token}
        {...ROLE.region}
      >
        <div className="flex flex-row gap-1 items-center">
          <ColorSwatch className="w-8 h-1 rounded-lg ring-1 ring-border" />
          <span className="font-bold text-foreground">{props.token}</span>
        </div>
        <ColorField className="flex flex-col" aria-label="Hex value">
          <div className="flex flex-row items-center gap-2">
            <Label>Hex</Label>
            <Input style={{ flexGrow: 1 }} />
          </div>
        </ColorField>
        <ColorSwatchPicker aria-label="Presets">
          {PRESETS.map((color) => (
            <ColorSwatchPickerItem key={color} color={color} />
          ))}
        </ColorSwatchPicker>
      </div>
    </ColorPicker>
  );
}

const label = (name: TokenName): string => name.replace("--color-", "");

function Export(props: { block: string; clipboard?: Clipboard | undefined }): ReactElement {
  const [status, setStatus] = useState("");
  const copy = (): void => {
    if (props.clipboard === undefined) {
      setStatus("Copy needs a terminal with clipboard access");
      return;
    }
    void props.clipboard.write(props.block).then((receipt) => {
      setStatus(
        receipt.ok
          ? `Copied the @theme block (OSC 52, ${receipt.acceptance})`
          : `Copy failed: ${receipt.message}`,
      );
      return undefined;
    });
  };
  return (
    <Section title="Tailwind v4 export">
      <div className="flex flex-row gap-2 mb-1">
        <TooltipTrigger>
          <Button onPress={copy} aria-label="Copy @theme">
            <IconLabel icon={ICON.copy} label="Copy @theme" />
          </Button>
          <Tooltip className="bg-card text-foreground border border-border rounded-lg px-2">
            Copies the block over OSC 52
          </Tooltip>
        </TooltipTrigger>
        <span {...ROLE.status} className="text-muted-foreground">
          {status}
        </span>
      </div>
      <div className="flex flex-col bg-card rounded-lg px-2 py-1">
        <span className="font-mono whitespace-pre text-foreground">{props.block}</span>
      </div>
    </Section>
  );
}

/** Edits the tokens of the active mode; the whole app re-themes as a value changes. */
export function TokenEditor(props: AppPageProps): ReactElement {
  const [token, setToken] = useState<TokenName>("--color-primary");
  const { tokens, mode, clipboard } = props;
  const wide = pageWidth(useRenderContext().viewport.columns) >= 56;
  return (
    <div className="flex flex-col gap-[16px]">
      <span className="whitespace-pre-wrap text-muted-foreground">
        {`Pick a token and change its colour: every component re-themes at once. Editing the ${THEME_INFO[mode].name} theme. Radius and spacing tokens do not apply: the terminal draws on a cell grid.`}
      </span>
      <div className={`flex ${wide ? "flex-row gap-4" : "flex-col gap-[16px]"}`}>
        <ListBox
          aria-label="Tokens"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[token]}
          onSelectionChange={(keys) => {
            const next = keys === "all" ? undefined : TOKEN_NAMES.find((name) => keys.has(name));
            if (next !== undefined) setToken(next);
          }}
          className={`flex flex-col ${wide ? "w-[26ch] shrink-0" : ""}`}
        >
          {TOKEN_NAMES.map((name) => (
            <ListBoxItem key={name} id={name} textValue={label(name)}>
              <div className="flex flex-row gap-1 items-center">
                <ColorSwatch
                  color={tokens[name]}
                  className="w-3 h-1 rounded-md ring-1 ring-border"
                />
                <span>{label(name)}</span>
              </div>
            </ListBoxItem>
          ))}
        </ListBox>
        <Editor
          token={token}
          value={tokens[token]}
          onChange={(value) => props.setToken(token, value)}
        />
      </div>
      <div className="flex flex-row gap-2">
        <Button onPress={() => props.resetTokens()} variant="secondary">
          {`Reset ${mode} tokens`}
        </Button>
      </div>
      <Export block={themeBlock(tokens)} clipboard={clipboard} />
    </div>
  );
}
