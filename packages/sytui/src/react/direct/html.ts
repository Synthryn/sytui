import { BORDER_CLASS_NAME, OVERRIDES } from "../../jsx/class-names.ts";
import { ReactHostError } from "../host-props.ts";
import { watchHandlerResult } from "../../runtime/handler-result.ts";
import { isTextContent } from "./props.ts";
import { webClassName, type WebRewrite } from "./web-preset.ts";

type Props = Readonly<Record<string, unknown>>;
type Host = "view" | "text" | "input";

/** One tag's lowering: a native host element, default utilities (before the author's `className`) and fixed props. */
interface Entry {
  readonly host: Host;
  readonly className: string;
  readonly props?: Props;
}

/** An inline element: its text flows with the text around it and breaks between its words. */
const inline = (className = "", props?: Props): Entry => ({
  host: "view",
  className: className === "" ? "inline" : `inline ${className}`,
  ...(props === undefined ? {} : { props }),
});
/** A block of text. A word longer than the block breaks: a terminal cannot scroll sideways to the rest of it. */
const prose = (className = "", props?: Props): Entry =>
  block(`break-words${className === "" ? "" : ` ${className}`}`, props);
const block = (className = "", props?: Props): Entry => ({
  host: "view",
  className,
  ...(props === undefined ? {} : { props }),
});
const focusable: Props = { tabIndex: 0 };

const TABLE: ReadonlyMap<string, Entry> = new Map<string, Entry>([
  ["div", block()],
  ["section", block()],
  ["header", block()],
  ["footer", block()],
  ["nav", block("", { role: "navigation" })],
  ["main", block("", { role: "main" })],
  ["article", block("", { role: "article" })],
  ["aside", block("", { role: "complementary" })],
  ["form", block("", { role: "form" })],
  ["fieldset", block("border", { role: "group" })],
  ["legend", prose("font-bold")],
  ["ul", block("", { role: "list" })],
  ["ol", block("", { role: "list" })],
  ["li", prose("", { role: "listitem" })],
  ["table", block("flex flex-col", { role: "table" })],
  ["thead", block("flex flex-col", { role: "rowgroup" })],
  ["tbody", block("flex flex-col", { role: "rowgroup" })],
  ["tfoot", block("flex flex-col", { role: "rowgroup" })],
  ["tr", block("flex flex-row", { role: "row" })],
  ["th", prose("flex-1 max-w-full", { role: "columnheader" })],
  ["td", prose("flex-1 max-w-full", { role: "cell" })],
  ["details", block("", { role: "group" })],
  ["summary", prose("font-bold")],
  ["dialog", block("", { role: "dialog" })],
  ["select", block("", { role: "listbox" })],
  ["option", prose("", { role: "option", ...focusable })],
  ["p", prose()],
  ["span", { host: "text", className: "" }],
  ["label", inline()],
  ["h1", prose("font-bold", { role: "heading", "aria-level": 1 })],
  ["h2", prose("font-bold", { role: "heading", "aria-level": 2 })],
  ["h3", prose("font-bold", { role: "heading", "aria-level": 3 })],
  ["h4", prose("font-bold", { role: "heading", "aria-level": 4 })],
  ["h5", prose("font-bold", { role: "heading", "aria-level": 5 })],
  ["h6", prose("font-bold", { role: "heading", "aria-level": 6 })],
  ["a", inline("", { role: "link" })],
  ["button", block("inline-block", { role: "button", ...focusable })],
  ["strong", inline("font-bold")],
  ["b", inline("font-bold")],
  ["em", inline("italic")],
  ["i", inline("italic")],
  ["u", inline("underline")],
  ["s", inline("line-through")],
  ["small", inline("text-muted-foreground")],
  ["mark", inline()],
  ["code", inline()],
  ["pre", prose("whitespace-pre-wrap bg-muted px-1", { "data-pre": "" })],
  ["kbd", block("inline-block")],
  ["hr", block("w-full border-t", { role: "separator" })],
  ["br", { host: "text", className: "whitespace-pre", props: { children: "\n" } }],
  ["img", { host: "text", className: "", props: { role: "img" } }],
  ["progress", { host: "text", className: "", props: { role: "progressbar" } }],
  ["meter", { host: "text", className: "", props: { role: "meter" } }],
  ["input", { host: "input", className: "inline-block" }],
  ["textarea", { host: "input", className: "inline-block", props: { multiline: true } }],
]);

/** Whether an element of `tag` stands in a line of text, unless its classes say otherwise. */
export function isInlineTag(tag: string): boolean {
  const entry = TABLE.get(tag);
  return (
    tag === "text" ||
    entry?.host === "text" ||
    entry?.className.startsWith("inline ") === true ||
    entry?.className === "inline"
  );
}

/** The default look of tags a browser's reset leaves plain; `preflight` drops it. */
const LOOKS: ReadonlyMap<string, string> = new Map([
  ["a", "underline"],
  ["li", "pl-2"],
  ["tr", "gap-1"],
  ["th", "font-bold"],
  ["mark", "bg-accent text-accent-foreground"],
  // Padding would move the first line of a block of code alone.
  ["code", "bg-muted px-1 in-data-pre:px-0"],
  ["kbd", "border px-1"],
]);

/** Elements that need a browser engine. Each throws, naming the SyTUI component that does the job. */
const REJECTED: ReadonlyMap<string, string> = new Map([
  [
    "script",
    "SyTUI renders from TypeScript modules and runs no scripts; there is no component for it",
  ],
  ["style", "style with the className prop, or a theme with <ThemeProvider>"],
  ["iframe", "embed a terminal with <TerminalSurface>"],
  ["video", "show media with <Image>"],
  ["audio", "SyTUI has no audio; there is no component for it"],
  ["canvas", "draw with <Canvas>"],
  ["svg", "draw with <Canvas> or show a picture with <Image>"],
  ["object", "show a picture with <Image> or draw with <Canvas>"],
  ["embed", "embed a terminal with <TerminalSurface> or show a picture with <Image>"],
]);

const BAR_CELLS = 10;
const BAR_PROPS: ReadonlySet<string> = new Set(["value", "min", "max", "low", "high", "optimum"]);

function numeric(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** `progress` and `meter` draw a text bar from `value` of `max` (and `min` for a meter). */
function barOf(props: Props, meter: boolean): Props {
  const min = meter ? numeric(props.min, 0) : 0;
  const max = numeric(props.max, 1);
  const value = props.value === undefined ? undefined : numeric(props.value, min);
  if (value === undefined) return { children: "[" + "-".repeat(BAR_CELLS) + "]" };
  const span = max - min;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;
  const filled = Math.round(ratio * BAR_CELLS);
  return {
    children: `[${"#".repeat(filled)}${"-".repeat(BAR_CELLS - filled)}] ${Math.round(ratio * 100)}%`,
    "aria-valuenow": Math.round(value),
    "aria-valuemin": Math.round(min),
    "aria-valuemax": Math.round(max),
  };
}

/**
 * DOM names for what the host already calls something else. Two handlers written both run, the DOM
 * name first; of two values the host name wins.
 */
const RENAMED: ReadonlyMap<string, string> = new Map([
  ["onClick", "onPress"],
  ["onMouseEnter", "onHoverStart"],
  ["onMouseLeave", "onHoverEnd"],
  ["onInput", "onChange"],
  ["disabled", "isDisabled"],
]);

/** `first` then `second` on one event; neither a throw nor a promise of the first holds the second back. */
function inOrder(
  first: (event: unknown) => unknown,
  second: (event: unknown) => unknown,
): (event: unknown) => void {
  return (event) => {
    try {
      watchHandlerResult(first(event));
    } finally {
      watchHandlerResult(second(event));
    }
  };
}

function submitOnEnter(props: Props): (event: unknown) => void {
  const onSubmit = props.onSubmit as (event: unknown) => void;
  const onKeyDown = props.onKeyDown as ((event: unknown) => void) | undefined;
  return (event) => {
    onKeyDown?.(event);
    const key = event as { key?: unknown; defaultPrevented?: unknown; target?: unknown };
    if (key.key === "Enter" && key.defaultPrevented !== true) {
      onSubmit({ type: "submit", target: key.target });
    }
  };
}

export interface HostElement {
  readonly type: string;
  readonly props: Props;
}

/**
 * Lowers an HTML tag to the host element the renderer draws. Tags are a lookup, not a DOM: every
 * element becomes a `view` (strings inside become text) except `span` (while it holds text only), `img`, `progress` and
 * `meter`, the text leaves that hold strings only, and `input`/`textarea`, which are the host
 * input. Any other type is returned unchanged. With `preflight` the tags take no default look and
 * their borders the theme's border colour, as under Tailwind's reset. `onRewrite` turns on the web
 * preset's rewrite of low fixed heights (see `webClassName`) and is told of each one.
 */
export function hostElementOf(
  type: string,
  props: Props,
  preflight = false,
  onRewrite?: (rewrite: WebRewrite) => void,
  /** The instance is a `view` already: a `span` that held an element stays one for its life. */
  nested = false,
): HostElement {
  const rejected = REJECTED.get(type);
  if (rejected !== undefined) {
    throw new ReactHostError(`<${type}> needs a browser engine and is not supported: ${rejected}.`);
  }
  // Anything but plain text may draw elements, now or later: a component, a fragment, an element.
  const entry =
    type === "span" && (nested || !isTextContent(props.children)) ? NESTING_SPAN : TABLE.get(type);
  if (entry === undefined) return { type, props };
  // React never mutates a props object, and the host config asks about the same one several times
  // per update (text ownership, create or update, the previous props of the next update).
  const known = LOWERED.get(props);
  const web = onRewrite !== undefined;
  if (
    known?.source === type &&
    known.entry === entry &&
    known.preflight === preflight &&
    known.web === web
  ) {
    return known.element;
  }
  const element = lower(type, props, entry, preflight, onRewrite);
  LOWERED.set(props, { source: type, entry, preflight, web, element });
  return element;
}

/** A span holding more than plain text: a text host takes text only. */
const NESTING_SPAN = inline();

interface Lowered {
  readonly source: string;
  readonly entry: Entry;
  readonly preflight: boolean;
  readonly web: boolean;
  readonly element: HostElement;
}

const LOWERED = new WeakMap<Props, Lowered>();

/** The element's class lists, later ones over earlier ones. */
function classListsOf(
  type: string,
  props: Props,
  entry: Entry,
  preflight: boolean,
  hidden: boolean,
  onRewrite: ((rewrite: WebRewrite) => void) | undefined,
): string {
  const written = typeof props.className === "string" ? props.className : "";
  // A field holds its value; anything else holds what is written inside it.
  const holdsContent = entry.host === "input" || (props.children ?? null) !== null;
  const author =
    onRewrite === undefined ? written : webClassName(type, written, holdsContent, onRewrite);
  // The tag's defaults never beat the author's class, as in a browser.
  const look = preflight ? "" : (LOOKS.get(type) ?? "");
  const defaults = [entry.className, look].filter(Boolean).join(" ");
  // Its own list: every default and every class of the author names a colour over it.
  const border = preflight ? BORDER_CLASS_NAME : "";
  return [border, defaults, author, hidden ? "hidden" : ""].filter(Boolean).join(` ${OVERRIDES} `);
}

/** Whether an input's `type` hides its value; as in HTML, capitals do not matter. */
export function isPasswordType(type: unknown): boolean {
  return typeof type === "string" && type.toLowerCase() === "password";
}

function lower(
  type: string,
  props: Props,
  entry: Entry,
  preflight: boolean,
  onRewrite: ((rewrite: WebRewrite) => void) | undefined,
): HostElement {
  const out: Record<string, unknown> = { ...entry.props };
  const bar = type === "progress" || type === "meter";
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || (bar && BAR_PROPS.has(name))) continue;
    const renamed = RENAMED.get(name);
    if (renamed === undefined) out[name] = value;
    else if (props[renamed] === undefined) out[renamed] = value;
  }
  // After the loop, which writes the host's own name as it meets it.
  for (const [dom, host] of RENAMED) {
    const first = props[dom];
    const second = props[host];
    if (typeof first === "function" && typeof second === "function") {
      out[host] = inOrder(
        first as (event: unknown) => unknown,
        second as (event: unknown) => unknown,
      );
    }
  }
  if (bar) Object.assign(out, barOf(props, type === "meter"));
  if (type === "input" && isPasswordType(props.type)) out.inputMask = true;
  // `optional:` and `required:` both match on an explicit value, as a browser's controls do.
  if (entry.host === "input") out["aria-required"] ??= props.required === true;
  if (type === "img") out.children = typeof props.alt === "string" ? props.alt : "";
  if (type === "a" && props.href === undefined) delete out.role;
  if (type === "a" && props.href !== undefined) out.tabIndex ??= 0;
  if (type === "form" && typeof props.onSubmit === "function") {
    out.onKeyDown = submitOnEnter(props);
    delete out.onSubmit;
  }

  const hidden = props.hidden === true || (type === "dialog" && props.open !== true);
  delete out.hidden;
  const className = classListsOf(type, props, entry, preflight, hidden, onRewrite);
  if (className !== "") out.className = className;
  // A block lays its text and inline elements out as lines; a box with any other class is one already.
  else if (entry.host === "view") out.className = "block";
  else delete out.className;

  return { type: entry.host, props: out };
}
