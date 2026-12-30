import { useRef, useState, type ReactElement } from "react";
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
import { completeTheme, THEME_INFO, TOKEN_NAMES, type TokenName } from "./theme.ts";
import { pageWidth, type AppPageProps } from "./app-page.ts";
import { ROLE, Section, type Clipboard } from "./page.tsx";
import { IconLabel } from "./icon-label.tsx";

const PRESETS = ["#38bdf8", "#ef4444", "#f5a524", "#30a46c", "#8e4ec6", "#fafafa", "#71717a"];

function Editor(props: {
  token: TokenName;
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  const [refused, setRefused] = useState("");
  // What was typed and has not become a colour; leaving the field or Enter says why.
  const pending = useRef("");
  const finish = (): void => {
    const text = pending.current;
    if (text !== "" && !/^#[0-9a-f]{6}$/iu.test(text)) setRefused(notAColour(text));
  };
  return (
    <ColorPicker
      value={props.value}
      onChange={(color) => {
        pending.current = "";
        setRefused("");
        props.onChange(color.toString("hex").toLowerCase());
      }}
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
            <Label className="translate-y-0">Hex</Label>
            <Input
              style={{ flexGrow: 1 }}
              onChange={(text) => {
                pending.current = text;
                setRefused(refusal(text));
              }}
              onBlur={finish}
              onKeyDown={(event) => {
                if (event.key === "Enter") finish();
              }}
            />
          </div>
        </ColorField>
        {refused === "" ? null : (
          <span {...ROLE.status} className="whitespace-normal text-destructive">
            {refused}
          </span>
        )}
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

/** Text tokens and what they are drawn on. */
const TEXT_PAIRS: readonly (readonly [TokenName, TokenName])[] = [
  ["--color-foreground", "--color-background"],
  ["--color-foreground", "--color-card"],
  ["--color-muted-foreground", "--color-background"],
  ["--color-muted-foreground", "--color-card"],
  ["--color-primary-foreground", "--color-primary"],
  ["--color-accent-foreground", "--color-accent"],
  ["--color-selection-foreground", "--color-selection"],
  ["--color-secondary-foreground", "--color-secondary"],
  ["--color-destructive-foreground", "--color-destructive"],
];

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.040_45 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The pairs holding `token` that read below WCAG AA for text (4.5:1). */
function lowContrast(token: TokenName, tokens: AppPageProps["tokens"]): readonly string[] {
  return TEXT_PAIRS.filter((pair) => pair.includes(token)).flatMap(([text, surface]) => {
    const [low = 0, high = 0] = [luminance(tokens[text]), luminance(tokens[surface])].toSorted(
      (a, b) => a - b,
    );
    const ratio = (high + 0.05) / (low + 0.05);
    return ratio >= 4.5
      ? []
      : [
          `Low contrast: ${label(text)} on ${label(surface)} is ${ratio.toFixed(1)}:1, below 4.5:1.`,
        ];
  });
}

/** Why the hex field refuses `text`; empty while it may still become a colour. */
function refusal(text: string): string {
  const lower = text.toLowerCase();
  if (/^#?[0-9a-f]{0,6}$/u.test(lower) || /^[a-z]+$/u.test(lower)) return "";
  return notAColour(text);
}

const notAColour = (text: string): string =>
  `"${text}" is not a colour: type #rrggbb or a colour name. Alpha is not supported.`;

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
      <div className="flex flex-row items-center gap-2 mb-1">
        <TooltipTrigger>
          <Button onPress={copy} aria-label="Copy @theme">
            <IconLabel icon="copy" label="Copy @theme" />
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

export function TokenEditor(props: AppPageProps): ReactElement {
  const [token, setToken] = useState<TokenName>("--color-primary");
  const { tokens, mode, clipboard } = props;
  const wide = pageWidth(useRenderContext().viewport.columns) >= 56;
  return (
    <div className="flex flex-col gap-[16px]">
      <span className="whitespace-pre-wrap text-muted-foreground">
        {`Pick a token and change its colour: every component re-themes at once. Editing the ${THEME_INFO[mode].name} theme. Only colours can be edited here. Popover, sidebar, input, chart-3, chart-4 and scrim are not listed: they follow the listed tokens or keep their default.`}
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
          className={`flex flex-col ${wide ? "w-[30ch] shrink-0" : ""}`}
        >
          {TOKEN_NAMES.map((name) => (
            <ListBoxItem key={name} id={name} textValue={label(name)}>
              <div className="flex flex-row gap-1 items-center">
                {/* Cells have no ring: half blocks give a dark swatch its edge there. */}
                <div className="flex flex-row shrink-0 items-center">
                  <span className="cell:text-border pixel:hidden" aria-hidden>
                    ▕
                  </span>
                  <ColorSwatch
                    color={tokens[name]}
                    className="w-[3ch] h-1 pixel:h-3 rounded-md pixel:ring-1 ring-border"
                  />
                  <span className="cell:text-border pixel:hidden" aria-hidden>
                    ▏
                  </span>
                </div>
                <span>{label(name)}</span>
              </div>
            </ListBoxItem>
          ))}
        </ListBox>
        <Editor
          key={token}
          token={token}
          value={tokens[token]}
          onChange={(value) => props.setToken(token, value)}
        />
      </div>
      {lowContrast(token, tokens).map((warning) => (
        <span key={warning} className="whitespace-normal text-destructive">
          {warning}
        </span>
      ))}
      <div className="flex flex-row gap-2">
        <Button onPress={() => props.resetTokens()} variant="secondary">
          {`Reset ${THEME_INFO[mode].name} tokens`}
        </Button>
      </div>
      <Export block={componentThemeCss(completeTheme(tokens))} clipboard={clipboard} />
    </div>
  );
}
