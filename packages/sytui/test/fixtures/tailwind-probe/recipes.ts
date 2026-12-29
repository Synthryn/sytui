// One fixture per eligible inventory row. A recipe says how to build a scene that can actually
// observe the utility (what the candidate lands on, what contrasting control to compare with,
// how a variant's condition is switched on) and in which evidence channel the effect shows.
import { createElement as h, useState, type ReactElement } from "react";
import type { RenderOptions, RenderResult } from "../../../src/testing.ts";
import type { inventory } from "./inventory.ts";

export type Row = (typeof inventory)[number];
/** What a variant's `act` drives: the simulated user of whichever session shows the scene. */
export type Actor = Pick<RenderResult, "user">;
export type Channel = "geometry" | "paint" | "text";
export type Environment = NonNullable<RenderOptions["styleEnvironment"]>;
export type Scene = (classes: string, on: boolean) => ReactElement;
type Props = Record<string, unknown>;

export interface Variant {
  /** Terminal preferences/capabilities that make the condition false (`off`) or true (`on`). */
  readonly env?: { readonly off: Environment; readonly on: Environment };
  /** Viewport sizes (columns, rows) that make the condition false or true. */
  readonly size?: {
    readonly off: readonly [number, number];
    readonly on: readonly [number, number];
  };
  /** The inactive side cannot be produced by the test terminal (mouse capture is negotiated). */
  readonly activeOnly?: boolean;
  /** Drive pointer/keyboard state; the scene itself toggles structure and props. */
  readonly act?: (mounted: Actor, on: boolean) => Promise<void>;
}

export interface Recipe {
  readonly channel: Channel;
  /** Classes of the contrasting control (same scene, no candidate). */
  readonly control: string;
  readonly scene: Scene;
  /** Present for conditional rows: inactive must equal the control, active must differ. */
  readonly variant: Variant | null;
}

// Fixed cell size (8x16 px per cell): a percentage width needs a definite container.
const ROOT =
  "w-[640px] h-[384px] bg-zinc-800 text-zinc-400 [--accent:#ff0000] [--sidebar:80px] [--size:24px] [--gap:16px]";
const PROBE = "w-[160px] h-[128px]";
// The default sans draws a coloured label as pixels; the probe grades boxes, so its labels stay cells.
const KID = "w-[32px] h-[16px] font-mono";
const LETTERS = ["A", "B", "C"] as const;
const WHEEL_DOWN = "\u001b[<65;3;3M";
const WHEEL_UP = "\u001b[<64;3;3M";

const cx = (...parts: readonly (string | false | undefined)[]): string =>
  parts.filter((part) => part !== undefined && part !== false && part !== "").join(" ");

/** Colons inside arbitrary values/selectors are not variant separators. */
function utility(className: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < className.length; index += 1) {
    const char = className[index];
    if (char === "[" || char === "(") depth += 1;
    if (char === "]" || char === ")") depth -= 1;
    if (char === ":" && depth === 0) start = index + 1;
  }
  return className.slice(start);
}

interface ProbeOptions {
  readonly probe: string;
  readonly kid?: string;
  /** Per-child classes replacing `kid` (by index). */
  readonly kids?: readonly string[];
  readonly letters?: readonly string[];
  /** Where the candidate lands: the probe, its first child, or every child. */
  readonly on?: "probe" | "first" | "all";
  readonly props?: (on: boolean) => Props;
  readonly focusable?: boolean;
}

function probeScene(options: ProbeOptions): Scene {
  const target = options.on ?? "probe";
  const letters = options.letters ?? LETTERS;
  return (classes, on) =>
    h(
      "view",
      {
        className: cx(options.probe, target === "probe" && classes),
        ...(options.focusable === false ? {} : { onPress: () => undefined }),
        role: "region",
        "aria-label": "probe",
        "data-state": on ? "open" : "closed",
        "aria-expanded": on,
        ...options.props?.(on),
      },
      ...letters.map((text, index) =>
        h(
          "text",
          {
            key: text,
            className: cx(
              options.kids?.[index] ?? options.kid ?? KID,
              (target === "all" || (target === "first" && index === 0)) && classes,
            ),
          },
          text,
        ),
      ),
    );
}

const WORDS = "Ab cd ef gh ij kl mn op";
const LONG_WORD = "Abcdefghijklmnopqrstuvwxyz";
// Longer than two rows at either route's widths, so a clamp of two rows hides some of it.
const LONG_TEXT = `${WORDS} ${WORDS} ${WORDS}`;
function words(classes: string, probe = "w-[80px] h-[128px] bg-blue-600", content = WORDS) {
  return h(
    "view",
    { className: probe },
    h("text", { className: cx("block w-[80px]", classes) }, content),
  );
}

function defaultProbe(row: Row, name: string): { probe: string; first: boolean; channel: Channel } {
  const category = row.category;
  const paintFamily = ["Colors", "Borders/radius", "Effects", "Gradients", "Filters"].includes(
    category,
  );
  const channel: Channel =
    paintFamily || /^(?:font-bold|font-\[600\]|italic|underline|line-through)$/u.test(name)
      ? "paint"
      : ["Typography", "Display/overflow"].includes(category)
        ? "text"
        : /(?:bg-|text-white|opacity|ring|outline|border)/u.test(name)
          ? "paint"
          : "geometry";
  let probe = PROBE;
  const first = /^(?:flex-1|grow|basis-|self-|order-|col-span-|text-shadow)/u.test(name);
  if (/^w-|^max-w-|^min-w-/u.test(name)) probe = probe.replace("w-[160px]", "");
  // CSS ignores aspect-ratio when both width and height are definite.
  if (/^h-|^size-|^aspect-/u.test(name)) probe = probe.replace("h-[128px]", "");
  if (category === "Flexbox") probe += " flex";
  if (category === "Grid" || name.startsWith("grid-") || name === "col-span-2") probe += " grid";
  if (name.startsWith("gap") || name.startsWith("space")) probe += " flex";
  if (/^(?:inset|top-)/u.test(name)) probe += " relative";
  if (name === "border-dashed" || name.startsWith("border-zinc") || name === "border-red-500")
    probe += " border-2";
  if (name.startsWith("rounded")) probe += " border bg-blue-600";
  if (category === "Gradients") {
    probe += " from-red-500 to-blue-500";
    if (/^(?:from|via|to)-/u.test(name)) probe += " bg-linear-to-r";
    if (name.startsWith("from-")) probe = probe.replace(" from-red-500", "");
    if (name.startsWith("to-")) probe = probe.replace(" to-blue-500", "");
  }
  // `block` is the default display of a view: the probe starts hidden so the variant can show it.
  if (name === "block" && name !== row.className) probe += " hidden";
  if (
    name.startsWith("opacity-") ||
    /^(?:disabled|not-hover|in-focus):opacity/u.test(row.className)
  )
    probe += " bg-blue-600";
  // Colour-only utilities are invisible without the width/shape they colour.
  if (/^ring-(?!\d)/u.test(name)) probe += " ring-2";
  if (/^shadow-(?!(?:sm|md|lg|xl|2xl|xs|none)$)[a-z]+-\d/u.test(name)) probe += " shadow-md";
  if (name.startsWith("outline-offset")) probe += " outline-2";
  // Colour filters need saturated content: a grey is a fixed point of grayscale/saturate.
  if (category === "Filters") probe += " bg-blue-600";
  // Shadows and rings paint outside the box: leave room for them.
  if (/^(?:shadow|inset-shadow|drop-shadow|ring)/u.test(name)) probe += " m-[32px]";
  if (channel !== "paint") probe += " bg-blue-600";
  return { probe: probe.trim(), first, channel };
}

const CONTROLS: Readonly<Record<string, string>> = {
  flex: "flex-col",
  "flex-row": "flex-col",
  "flex-col": "flex-row",
  "grid-cols-3": "grid-cols-1",
  "grid-flow-col": "grid-flow-row",
  "grid-rows-[auto_1fr]": "grid-rows-2",
  "auto-rows-fr": "auto-rows-auto",
  "items-center": "items-start",
  "justify-between": "justify-start",
  "place-items-center": "place-items-start",
  "self-end": "self-start",
  "min-w-0": "min-w-[240px]",
  "w-full": "w-[32px]",
  "w-dvw": "w-[32px]",
  absolute: "relative",
  "inset-0": "inset-[32px]",
  visible: "invisible",
  block: "hidden",
  "inline-flex": "hidden",
  "text-white": "text-red-500",
  "text-current": "text-red-500",
  "bg-transparent": "bg-red-500",
  "text-ellipsis": "text-clip",
  "whitespace-nowrap": "whitespace-normal",
  "break-words": "[overflow-wrap:normal]",
  "text-center": "text-left",
  "text-right": "text-left",
  "bg-linear-to-r": "bg-linear-to-b",
  "bg-radial": "bg-linear-to-r",
  "bg-conic": "bg-linear-to-r",
  "bg-linear-45": "bg-linear-to-b",
  "from-blue-500": "from-red-500",
  "via-purple-500": "via-red-500",
  "to-pink-500": "to-red-500",
  "border-dashed": "border-solid",
  rounded: "rounded-none",
  "rounded-xl": "rounded-none",
  "rounded-full": "rounded-none",
  "rounded-t-lg": "rounded-none",
  "ring-blue-500": "ring-red-500",
  "shadow-blue-500/50": "shadow-red-500",
  "outline-offset-2": "outline-offset-0",
  "fill-current": "fill-red-500",
  "accent-pink-500": "accent-red-500",
  "caret-blue-500": "caret-red-500",
};

const hover = async (mounted: Actor, on: boolean): Promise<void> =>
  mounted.user.pointer({ column: on ? 1 : 70, row: on ? 1 : 20, action: "move" });
const unhover = async (mounted: Actor, on: boolean): Promise<void> => hover(mounted, !on);
/** Enter shows the spacer's focus, so Tab moves it to the probe from any state; pressing the spacer moves it back. */
const focus = async (mounted: Actor, on: boolean): Promise<void> => {
  if (on) {
    await mounted.user.keyboard("{Enter}{Tab}");
    return;
  }
  await mounted.user.pointer({ column: 0, row: 0, action: "down" });
  await mounted.user.pointer({ column: 0, row: 0, action: "up" });
};
const press = async (mounted: Actor, on: boolean): Promise<void> =>
  mounted.user.pointer({ column: 1, row: 1, action: on ? "down" : "up" });
// Notches accelerate with their timing, so the way back takes more of them and stops at the top.
const scrolled = async (mounted: Actor, on: boolean): Promise<void> => {
  await mounted.user.keyboard(on ? WHEEL_DOWN.repeat(3) : WHEEL_UP.repeat(24));
};

const SIZES: Readonly<Record<string, readonly [number, number]>> = {
  "sm:flex": [80, 24],
  "md:grid-cols-2": [96, 24],
  "lg:p-8": [128, 24],
  "max-md:hidden": [95, 24],
  "min-[40rem]:flex": [80, 24],
  "portrait:hidden": [30, 24],
  "landscape:hidden": [80, 24],
};
const OFF_SIZE: Readonly<Record<string, readonly [number, number]>> = {
  "sm:flex": [79, 24],
  "md:grid-cols-2": [95, 24],
  "lg:p-8": [127, 24],
  "max-md:hidden": [96, 24],
  "min-[40rem]:flex": [79, 24],
  "portrait:hidden": [80, 24],
  "landscape:hidden": [30, 24],
};
const ENV: Readonly<Record<string, { off: Environment; on: Environment }>> = {
  "dark:bg-black": { off: { colorScheme: "light" }, on: { colorScheme: "dark" } },
  "motion-reduce:transition-none": { off: { reducedMotion: false }, on: { reducedMotion: true } },
  "motion-safe:animate-spin": { off: { reducedMotion: true }, on: { reducedMotion: false } },
  "contrast-more:border": { off: { contrast: "no-preference" }, on: { contrast: "more" } },
  "forced-colors:border": { off: { noColor: false }, on: { noColor: true } },
};
const ACTS: Readonly<Record<string, NonNullable<Variant["act"]>>> = {
  "hover:bg-blue-500": hover,
  "group-hover:text-white": hover,
  "not-hover:opacity-75": unhover,
  "focus:ring-2": focus,
  "focus-visible:outline": focus,
  "in-focus:opacity-100": focus,
  "active:scale-95": press,
};

/** A press on `overlay` lands on it, or on the element below when the overlay is not hit. */
function PressTarget(props: { readonly overlay: string }): ReactElement {
  const [pressed, setPressed] = useState("none");
  return h(
    "view",
    { className: "relative w-[160px] h-[64px]" },
    h(
      "view",
      { key: "below", onPress: () => setPressed("below"), className: "w-[160px] h-[64px]" },
      h("text", null, `pressed:${pressed}`),
    ),
    h("view", {
      key: "overlay",
      onPress: () => setPressed("overlay"),
      className: `absolute top-0 left-0 w-[160px] h-[64px] ${props.overlay}`,
    }),
  );
}
const click: NonNullable<Variant["act"]> = async (mounted) => {
  await mounted.user.pointer({ column: 1, row: 1, action: "down" });
  await mounted.user.pointer({ column: 1, row: 1, action: "up" });
};

// A key scrolls one column, which a snapping box turns into its own resting place.
const stepped = async (mounted: Actor): Promise<void> => {
  await mounted.user.keyboard("{ArrowRight}");
};

/**
 * A scrolling row of snap points. A key scrolls one column on from the first of them, and a box that
 * snaps rests on the next one: a near snap only within a third of its own width.
 */
const snapScene = (box: string, kid: string): Scene =>
  probeScene({
    probe: cx("flex h-[64px] overflow-x-auto bg-blue-600", box),
    kid: cx("shrink-0 h-[16px] snap-start font-mono", kid),
  });

/** Scenes that need more than a probe with three children. */
function customScene(row: Row): { scene: Scene; control?: string } | null {
  switch (row.className) {
    case "snap-x":
      return { scene: snapScene("w-[96px]", "w-[40px]") };
    case "snap-mandatory":
      return { scene: snapScene("w-[160px] snap-x", "w-[96px]") };
    case "min-w-0":
      return {
        scene: probeScene({
          probe: "flex w-[80px] h-[128px] bg-blue-600",
          on: "first",
        }),
      };
    case "absolute":
    case "fixed":
      return {
        scene: (classes, on) =>
          h(
            "view",
            null,
            probeScene({ probe: `${PROBE} bg-blue-600` })(classes, on),
            h("text", { key: "z", className: KID }, "Z"),
          ),
        control: "relative",
      };
    case "shrink-0":
      return {
        scene: probeScene({
          probe: "flex w-[80px] h-[128px] bg-blue-600",
          kid: "w-[64px] h-[16px] min-w-0",
          on: "first",
        }),
        control: "shrink",
      };
    case "flex-wrap":
      return {
        scene: probeScene({
          probe: "flex w-[80px] h-[128px] bg-blue-600",
          kid: "w-[64px] h-[16px] min-w-0",
        }),
        control: "flex-nowrap",
      };
    case "grid":
      return { scene: probeScene({ probe: `${PROBE} bg-blue-600` }), control: "flex" };
    case "auto-rows-fr":
      return {
        scene: probeScene({
          probe: "grid w-[160px] bg-blue-600",
          kids: ["w-[32px] h-[48px]", KID, KID],
        }),
        control: "auto-rows-auto",
      };
    case "relative":
      return {
        scene: probeScene({ probe: `${PROBE} top-[16px] left-[16px] bg-blue-600` }),
        control: "static",
      };
    case "overflow-hidden":
    case "overflow-y-auto":
      return {
        scene: probeScene({ probe: "w-[160px] h-[16px] bg-blue-600", kid: cx("block", KID) }),
        control: "overflow-visible",
      };
    case "z-10":
      return {
        scene: (classes) =>
          h(
            "view",
            { className: "relative w-[160px] h-[128px]" },
            h("view", {
              key: "a",
              className: cx("absolute top-0 left-0 w-[64px] h-[32px] bg-red-500", classes),
            }),
            h("view", {
              key: "b",
              className: "absolute top-[16px] left-[32px] w-[64px] h-[32px] bg-green-500",
            }),
          ),
      };
    case "sticky":
      return {
        scene: (classes) =>
          h(
            "scroll-area",
            { className: "overflow-y-auto w-[160px] h-[64px] bg-blue-600" },
            h("view", { key: "h", className: cx("top-0 h-[16px] bg-red-500", classes) }, "H"),
            ...Array.from({ length: 8 }, (_, index) =>
              h("text", { key: index, className: "block h-[16px]" }, `row${String(index)}`),
            ),
          ),
        control: "relative",
      };
    case "pointer-events-none":
      return {
        scene: (classes) => h(PressTarget, { overlay: classes }),
        control: "pointer-events-auto",
      };
    case "fill-current":
      return {
        scene: (classes) =>
          h(
            "view",
            { className: PROBE },
            h("text", { className: cx("bg-blue-600", classes) }, "ab"),
          ),
      };
    case "accent-pink-500":
    case "caret-blue-500":
      return {
        scene: (classes) =>
          h(
            "view",
            { className: PROBE },
            h("input", { className: cx("w-[96px]", classes), value: "ab" }),
          ),
      };
    case "[--gap:4px]":
      return { scene: probeScene({ probe: `flex gap-(--gap) ${PROBE} bg-blue-600` }) };
    case "!p-4":
    case "p-4!":
      return { scene: probeScene({ probe: `${PROBE} p-8 bg-blue-600` }) };
    case "*:p-2":
      return { scene: probeScene({ probe: `${PROBE} bg-blue-600` }) };
    case "@container":
      return {
        scene: (classes) =>
          h(
            "view",
            { className: cx("w-full", classes) },
            h("view", { className: "@sm:flex @sm:bg-red-500 w-[160px] h-[32px]" }, "ab"),
          ),
      };
    case "@md:flex":
    case "@max-sm:hidden":
      return {
        scene: (classes, on) =>
          h(
            "view",
            {
              className: cx(
                "@container",
                (row.className === "@md:flex") === on ? "w-full" : "w-[64px]",
              ),
            },
            probeScene({ probe: `${PROBE} bg-blue-600` })(classes, on),
          ),
      };
    default:
      return null;
  }
}

/** Structural and state scenes for variant rows. */
function variantScene(row: Row, probe: string): Scene {
  const className = row.className;
  const stateProps = (on: boolean): Props => ({
    disabled: className.startsWith("disabled:") && on,
    ...(className.startsWith("disabled:") ? { semantics: { state: { disabled: on } } } : {}),
    selected: className.startsWith("aria-selected:") && on,
    "aria-selected": className.startsWith("aria-selected:") ? on : undefined,
    "aria-invalid": className.startsWith("invalid:") ? on : undefined,
  });
  const plain = probeScene({ probe, props: stateProps });
  let scene = plain;
  if (className.startsWith("has-")) {
    scene = (classes, on) =>
      h(
        "view",
        { className: cx(probe, classes) },
        h("view", { key: "c", checked: on, "aria-checked": on, className: KID }),
        h("text", { key: "t", className: KID }, "A"),
      );
  } else if (className.startsWith("in-focus:")) {
    scene = (classes, on) =>
      h(
        "view",
        null,
        h("view", { key: "s", onPress: () => undefined, className: "w-[32px] h-[16px]" }),
        h(
          "view",
          { key: "o", onPress: () => undefined, "aria-label": "outer", className: "w-full" },
          probeScene({ probe: cx(probe, "opacity-50"), focusable: false })(classes, on),
        ),
      );
  } else if (/^focus(?:-visible)?:/u.test(className)) {
    // The first focusable control is focused on mount: a preceding one keeps the probe unfocused until Tab.
    scene = (classes, on) =>
      h(
        "view",
        null,
        h("view", { key: "s", onPress: () => undefined, className: "w-[32px] h-[16px]" }),
        plain(classes, on),
      );
  } else if (className.startsWith("first:") || className.startsWith("odd:")) {
    // Active when nothing precedes the probe; inactive when a spacer sibling is inserted before it.
    scene = (classes, on) =>
      h(
        "view",
        null,
        on ? null : h("view", { key: "s", className: "w-[32px] h-[16px]" }),
        probeScene({ probe: cx(probe, "mt-[16px]") })(classes, on),
      );
  } else if (className.startsWith("group-")) {
    scene = (classes, on) =>
      h("view", { className: "group", onPress: () => undefined }, plain(classes, on));
  } else if (className.startsWith("peer-")) {
    scene = (classes, on) =>
      h(
        "view",
        null,
        h("view", { className: "peer", checked: on, "aria-checked": on }),
        plain(classes, on),
      );
  }
  return scene;
}

export function recipe(row: Row): Recipe {
  const name = utility(row.className);
  const defaults = defaultProbe(row, name);
  const isVariant = name !== row.className && row.className !== "*:p-2";
  const custom = customScene(row);
  const forcedChannel: Channel | undefined =
    row.className === "z-10" || /^(?:fill|accent|caret)-/u.test(name)
      ? "paint"
      : row.className === "pointer-events-none"
        ? "text"
        : row.className === "sticky" || name.startsWith("overflow-")
          ? "text"
          : undefined;
  const variantEvidence: Channel = isVariant
    ? /(?:hidden|block|flex|grid|p-|mt-|border$)/u.test(name) &&
      !/(?:opacity|bg-|text-|outline|ring)/u.test(name)
      ? "geometry"
      : "paint"
    : defaults.channel;
  const channel = forcedChannel ?? variantEvidence;
  const textual = row.category === "Typography" || /(?:truncate|line-clamp|ellipsis)/u.test(name);
  const control = custom?.control ?? (isVariant ? "" : (CONTROLS[name] ?? ""));
  const { probe } = defaults;
  let scene: Scene;
  if (custom !== null) scene = custom.scene;
  else if (textual) {
    const short = /^text-(?:center|right)$/u.test(name);
    // Text wraps at word boundaries without any class; only a word wider than the box shows `break-words`.
    const content = short
      ? "Ab"
      : name === "break-words"
        ? LONG_WORD
        : name.startsWith("line-clamp")
          ? LONG_TEXT
          : WORDS;
    const base =
      "w-[80px] h-[128px] bg-blue-600" +
      (name === "text-ellipsis" ? " overflow-hidden whitespace-nowrap" : "");
    scene = (classes) => words(classes, base, content);
  } else if (isVariant) scene = variantScene(row, probe);
  else scene = probeScene({ probe, on: defaults.first ? "first" : "probe" });
  let variant: Variant | null = null;
  if (isVariant) {
    const on = SIZES[row.className];
    const off = OFF_SIZE[row.className];
    const env = ENV[row.className];
    const act = ACTS[row.className] ?? (row.className.startsWith("hover:") ? hover : undefined);
    variant = {
      ...(env === undefined ? {} : { env }),
      ...(on === undefined || off === undefined ? {} : { size: { on, off } }),
      ...(act === undefined ? {} : { act }),
    };
  }
  // `sticky` needs the scrolled state; it is static otherwise.
  if (row.className === "sticky") variant = { act: scrolled };
  // Snapping only shows after a scroll.
  if (name.startsWith("snap-")) variant = { activeOnly: true, act: stepped };
  if (row.className === "pointer-coarse:p-4") variant = { activeOnly: true };
  if (row.className === "pointer-events-none") variant = { activeOnly: true, act: click };
  const unrooted = scene;
  return {
    channel,
    control,
    scene: (classes, on) => h("view", { className: ROOT }, unrooted(classes, on)),
    variant,
  };
}
