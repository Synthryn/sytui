import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Badge,
  Button,
  Icon,
  Keyboard,
  Link,
  ThemeProvider,
  ToggleButton,
  ToggleButtonGroup,
  cn,
  type SytuiClipboard,
} from "@synthryn/sytui";

export type Clipboard = Pick<SytuiClipboard, "write">;

// `role` is accepted by the direct host but missing from the intrinsic element types.
export const ROLE = {
  region: { role: "region" },
  status: { role: "status" },
  document: { role: "document" },
};

export interface Look {
  /** Kitty graphics are drawn: hairlines, small type and round corners exist. */
  readonly pixels: boolean;
  /** Columns of the page between its margins. */
  readonly width: number;
}

export const LookContext = createContext<Look>({ pixels: false, width: 80 });
export const useLook = (): Look => useContext(LookContext);

const LINES = {
  top: "absolute inset-x-0 top-0 h-4 border-t border-border/30",
  bottom: "absolute inset-x-0 bottom-0 h-4 border-b border-border/30",
  right: "absolute inset-y-0 right-0 w-2 border-r border-border/30",
  left: "absolute inset-y-0 left-0 w-2 border-l border-border/30",
} as const;

/** A hairline on one edge of the nearest `relative` box. It takes no room; cells have no hairline and show none. */
export function Hairline({ edge }: { edge: keyof typeof LINES }): ReactElement | null {
  const { pixels } = useLook();
  return pixels ? <div className={LINES[edge]} aria-hidden /> : null;
}

/**
 * Where a component is shown inside a `Panel`: the page's own colour. Lists, menus, popovers and
 * code blocks are filled like the panel and would have no edge on it.
 */
export const STAGE = "bg-background";

/** The one raised surface of the app: a hairline and a fill with pixels, a fill on cells. */
export function Panel(props: {
  children: ReactNode;
  className?: string;
  label?: string;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <div
      className={cn(
        `relative flex flex-col bg-card ${pixels ? "rounded-xl inset-ring-1 inset-ring-border/30" : ""}`,
        props.className,
      )}
      {...(props.label === undefined ? {} : { ...ROLE.region, "aria-label": props.label })}
    >
      {props.children}
    </div>
  );
}

/** The bar at the top of a panel: a title at the left, an action at the right. */
export function PanelHead(props: { title: ReactNode; children?: ReactNode }): ReactElement {
  const { pixels } = useLook();
  return (
    <div
      className={`relative flex flex-row items-center justify-between pl-4 pr-2 ${pixels ? "h-8" : "pt-4"}`}
    >
      <span className={pixels ? "text-sm text-muted-foreground" : "text-muted-foreground"}>
        {props.title}
      </span>
      {props.children}
      <Hairline edge="bottom" />
    </div>
  );
}

/** Small print: column heads, captions, group names. */
export const CAPTION = "text-xs text-muted-foreground";
export const PROSE = "whitespace-normal text-muted-foreground";

export interface Choice {
  readonly id: string;
  readonly label: string;
}

/** A row of small choices, one of them chosen. Neutral, so that the colour on a page is the component's. */
export function Segments(props: {
  label: string;
  choices: readonly Choice[];
  value: string;
  onChange: (id: string) => void;
  /** Lets the choices take a second line. */
  wrap?: boolean;
}): ReactElement {
  const { pixels } = useLook();
  return (
    <ToggleButtonGroup
      aria-label={props.label}
      disallowEmptySelection
      selectedKeys={[props.value]}
      onSelectionChange={(keys) => {
        const next = props.choices.find((choice) => keys.has(choice.id));
        if (next !== undefined && next.id !== props.value) props.onChange(next.id);
      }}
      className={
        props.wrap === true
          ? "flex flex-row flex-wrap gap-x-1 gap-y-0"
          : `gap-0 w-fit ${pixels ? "rounded-md bg-muted" : ""}`
      }
    >
      {props.choices.map((choice) => (
        <ToggleButton
          key={choice.id}
          id={choice.id}
          size="small"
          className={`${pixels ? "rounded-sm text-sm" : ""} bg-transparent text-muted-foreground data-[hovered]:text-foreground data-[hovered]:bg-hover data-[selected]:bg-secondary data-[selected]:text-secondary-foreground data-[selected]:font-medium data-[selected]:data-[hovered]:bg-secondary`}
        >
          {choice.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

const TONES = {
  neutral: "bg-secondary text-secondary-foreground",
  brand: "bg-primary/20 text-foreground",
  good: "bg-emerald-500/15 text-success",
  bad: "bg-red-500/15 text-destructive",
  warn: "bg-amber-500/20 text-amber-800 dark:text-amber-300",
} as const;
export type Tone = keyof typeof TONES;

/** A quiet status word: a tint of its colour instead of a full fill, one step smaller than the text beside it. */
export function Pill({ tone, children }: { tone: Tone; children: string }): ReactElement {
  const { pixels } = useLook();
  return <Badge className={`${TONES[tone]} ${pixels ? "text-sm" : "px-1"}`}>{children}</Badge>;
}

/** A key legend, its letters in the middle of the cap. */
export function KeyCap({ children }: { children: string }): ReactElement {
  const { pixels } = useLook();
  return (
    <Keyboard
      className={
        pixels
          ? "flex flex-row justify-center min-w-[3ch] px-1 text-xs bg-muted ring-border/40"
          : "px-1"
      }
    >
      {children}
    </Keyboard>
  );
}

const COPIED_FOR_MS = 2000;

/** Copies `text` and says so in place. */
export function CopyButton(props: {
  text: string;
  label: string;
  clipboard: Clipboard | undefined;
  /** Where room is short: the copy sign alone on pixels, the bare word on cells. */
  compact?: boolean;
}): ReactElement {
  const { pixels } = useLook();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return undefined;
    const timer = setTimeout(() => setStatus("idle"), COPIED_FOR_MS);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = (): void => {
    if (props.clipboard === undefined) {
      setStatus("failed");
      return;
    }
    void props.clipboard.write(props.text).then((receipt) => {
      setStatus(receipt.ok ? "copied" : "failed");
      return undefined;
    });
  };
  const words = { idle: "Copy", copied: "Copied", failed: "No clipboard" }[status];
  return (
    <Button
      size="small"
      variant="quiet"
      aria-label={props.label}
      onPress={copy}
      className={`gap-1 ${props.compact === true && !pixels ? "px-0" : "px-1"} text-muted-foreground data-[hovered]:text-foreground`}
    >
      {/* Cells have no clear copy character, as CodeBlock knows: there the word stands alone. */}
      {status !== "copied" && !pixels ? null : (
        <Icon name={status === "copied" ? "check" : "copy"} />
      )}
      {pixels && props.compact === true && status !== "failed" ? null : (
        <span className="text-sm">{words}</span>
      )}
    </Button>
  );
}

/** Quieter scroll bars: the library's thumb takes `muted-foreground`, so its panel gets its own value. */
export function QuietScroll(props: {
  theme: Readonly<Record<string, string>>;
  thumb: string;
  renderPanel: (children: ReactNode) => ReactElement;
  children: ReactNode;
}): ReactElement {
  return (
    <ThemeProvider theme={{ "--color-muted-foreground": props.thumb }}>
      {props.renderPanel(<ThemeProvider theme={props.theme}>{props.children}</ThemeProvider>)}
    </ThemeProvider>
  );
}

/** A text link that reads as navigation: no underline, brighter when current. */
export function NavLink(props: {
  label: ReactNode;
  isCurrent: boolean;
  onPress: () => void;
  onKeyDown?: NonNullable<Parameters<typeof Link>[0]["onKeyDown"]>;
  className: string;
  name?: string;
}): ReactElement {
  return (
    <Link
      {...(props.isCurrent ? { "aria-current": "page" as const } : {})}
      {...(props.name === undefined ? {} : { "aria-label": props.name })}
      onPress={props.onPress}
      {...(props.onKeyDown === undefined ? {} : { onKeyDown: props.onKeyDown })}
      className={({ isCurrent, isHovered, isFocusVisible }) =>
        `flex flex-row items-center ${props.className} ${
          isFocusVisible
            ? "bg-ring text-ring-foreground"
            : isCurrent
              ? "bg-secondary text-foreground font-medium"
              : isHovered
                ? "bg-muted text-foreground"
                : "text-muted-foreground"
        }`
      }
    >
      {props.label}
    </Link>
  );
}
