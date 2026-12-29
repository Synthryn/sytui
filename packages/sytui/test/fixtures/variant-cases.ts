/**
 * One case per variant, or per way a variant can be true. The class under test is
 * `V:pl-[4ch] V:bg-[#ff0000]` on the element that holds "TT". Each case is read against Chrome's
 * answer in `variant-chrome.json`: per phase (or per environment), whether that element is red.
 */
import type { StyleEnvironment } from "../../src/index.ts";

export type Tree = string | readonly [string, Readonly<Record<string, unknown>>, ...Tree[]];
export type Op =
  | readonly ["set", boolean]
  | readonly ["tab" | "shifttab"]
  | readonly ["hover" | "click" | "down" | "up", string];
export interface Environment {
  readonly columns?: number;
  readonly rows?: number;
  readonly styleEnvironment?: StyleEnvironment;
}
export interface VariantCase {
  readonly id: string;
  readonly tree: (on: boolean) => Tree;
  /** Input before each reading of one mounted tree; absent when `environments` is given. */
  readonly phases?: readonly (readonly Op[])[];
  /** The width the phases are read at, where the variant needs more than 80 columns. */
  readonly columns?: number;
  /** One fresh mount per environment. */
  readonly environments?: readonly Environment[];
}

export const CASES: VariantCase[] = [];

const P = (v: string): string => `${v}:pl-[4ch] ${v}:bg-[#ff0000]`;
function T(v: string, props: Record<string, unknown> = {}, tag = "div"): Tree {
  return [tag, { ...props, className: P(v) }, "TT"];
}
function add(v: string, tree: VariantCase["tree"], phases: VariantCase["phases"], tag = ""): void {
  CASES.push({
    id: tag === "" ? v : `${v} · ${tag}`,
    tree,
    ...(phases === undefined ? {} : { phases }),
  });
}
const STILL: readonly (readonly Op[])[] = [[]];
const TOGGLE: readonly (readonly Op[])[] = [[], [["set", true]], [["set", false]]];
const flip = (v: string, tree: VariantCase["tree"], tag?: string): void =>
  add(v, tree, TOGGLE, tag);
/** The focusable button "ZZ" holds the initial focus. */
const wrap = (...rest: Tree[]): Tree => ["div", {}, ["button", { autoFocus: true }, "ZZ"], ...rest];
const fixed = (tree: Tree) => (): Tree => tree;
const TAB: Op = ["tab"];
const BACK: Op = ["shifttab"];
const AWAY: Op = ["hover", "ZZ"];
const HOVER = (target: string): VariantCase["phases"] => [[], [["hover", target]], [AWAY]];
const DOWN = (target: string): VariantCase["phases"] => [[], [["down", target]], [["up", target]]];
const TABBED: VariantCase["phases"] = [[], [TAB]];
const TAB_AND_BACK: VariantCase["phases"] = [[], [TAB], [BACK]];
const CLICKED: VariantCase["phases"] = [[], [["click", "TT"]]];

// Pointer and focus.
for (const [tag, element] of [
  ["button", "button"],
  ["plain div", "div"],
  ["span", "span"],
] as const) {
  add("hover", fixed(wrap(T("hover", {}, element))), HOVER("TT"), tag);
  add("active", fixed(wrap(T("active", {}, element))), DOWN("TT"), tag);
  add("not-hover", fixed(wrap(T("not-hover", {}, element))), HOVER("TT"), tag);
}
for (const v of ["focus", "focus-visible", "focus-within"]) {
  add(v, fixed(wrap(T(v, {}, "button"))), TAB_AND_BACK, "Tab to button");
}
add("focus-visible", fixed(wrap(T("focus-visible", {}, "button"))), CLICKED, "mouse click");
add("focus", fixed(wrap(T("focus", {}, "button"))), CLICKED, "mouse click");
add("focus", fixed(wrap(T("focus", { tabIndex: 0 }))), TABBED, "div tabIndex=0");
const parentOf = (v: string): Tree => ["div", { className: P(v) }, "TT", ["button", {}, "BB"]];
add("focus-within", fixed(wrap(parentOf("focus-within"))), TAB_AND_BACK, "parent of a button");
add("hover", fixed(wrap(parentOf("hover"))), HOVER("BB"), "parent of a hovered button");
add("not-focus", fixed(wrap(T("not-focus", {}, "button"))), TAB_AND_BACK);
add("not-focus", fixed(wrap(T("not-focus"))), STILL, "plain div");

// Form state.
const button =
  (v: string) =>
  (on: boolean): Tree =>
    wrap(T(v, on ? { disabled: true } : {}, "button"));
for (const v of ["disabled", "not-disabled", "enabled"]) flip(v, button(v));
function field(
  v: string,
  off: Record<string, unknown>,
  on: Record<string, unknown>,
  tag: string,
): void {
  flip(
    v,
    (state) =>
      wrap([
        "input",
        { type: "text", defaultValue: "TT", ...(state ? on : off), className: `${P(v)} w-[20ch]` },
      ]),
    tag,
  );
}
field("disabled", {}, { disabled: true }, "input");
field("required", {}, { required: true }, "input required");
const ariaRequired = [{ "aria-required": "false" }, { "aria-required": "true" }] as const;
field("required", ariaRequired[0], ariaRequired[1], "input aria-required (not CSS)");
field("optional", {}, { required: true }, "input without required");
field("read-only", {}, { readOnly: true }, "input readOnly");
field("invalid", {}, { pattern: "[0-9]+" }, "input pattern mismatch");
field("invalid", {}, { "aria-invalid": "true" }, "input aria-invalid (not CSS)");
field("valid", {}, { pattern: "[0-9]+" }, "input, no constraint");
field("valid", {}, { "aria-invalid": "false" }, "input aria-invalid=false (not CSS)");
field("user-invalid", {}, { "aria-invalid": "true" }, "input aria-invalid (not CSS)");
field("user-valid", {}, { "aria-invalid": "false" }, "input aria-invalid=false (not CSS)");
const checkbox = (className: string, on: boolean): Tree => [
  "input",
  { type: "checkbox", className: `${className} w-[20ch]`, checked: on, readOnly: true },
];
flip("checked", (on) => wrap(checkbox(P("checked"), on)), "input type=checkbox");
flip(
  "checked",
  (on) => wrap(T("checked", { role: "checkbox", "aria-checked": String(on) })),
  "role=checkbox aria-checked (not CSS)",
);
flip("has-checked", (on) => wrap(["div", { className: P("has-checked") }, "TT", checkbox("", on)]));
for (const v of ["peer-checked", "peer-checked/opt"]) {
  const marker = v.replace("-checked", "");
  flip(v, (on) => wrap(checkbox(marker, on), T(v)));
}
flip("group-has-checked", (on) =>
  wrap(["div", { className: "group" }, checkbox("", on), T("group-has-checked")]),
);
flip("peer-disabled", (on) =>
  wrap(["button", { className: "peer", disabled: on }, "PP"], T("peer-disabled")),
);
const invalidPeer =
  (v: string) =>
  (on: boolean): Tree =>
    wrap(
      ["input", { className: "peer w-[9ch]", defaultValue: "PP", "aria-invalid": String(on) }],
      T(v),
    );
flip("peer-invalid", invalidPeer("peer-invalid"), "aria-invalid peer (not CSS)");
flip("peer-aria-invalid", invalidPeer("peer-aria-invalid"));
add("visited", fixed(wrap(T("visited", { href: "#here" }, "a"))), CLICKED);

// Group, peer, in and has.
const grouped = (v: string, className = "group"): Tree =>
  wrap(["div", { className }, ["button", {}, "GG"], T(v)]);
add("group-hover", fixed(grouped("group-hover")), HOVER("GG"), "pointer on a button in the group");
add(
  "group-hover",
  fixed(grouped("group-hover")),
  HOVER("TT"),
  "pointer on plain text in the group",
);
add("group-hover/item", fixed(grouped("group-hover/item", "group/item")), HOVER("GG"));
add(
  "group-hover/item",
  fixed(grouped("group-hover/item", "group/other")),
  [[], [["hover", "GG"]]],
  "other name",
);
add("group-focus-within", fixed(grouped("group-focus-within")), TAB_AND_BACK);
for (const v of ["group-focus", "group-focus-visible"]) {
  add(v, fixed(wrap(["button", { className: "group" }, "GG", T(v)])), TABBED);
}
add(
  "group-active",
  fixed(wrap(["button", { className: "group", "aria-label": "GB" }, "GG", T("group-active")])),
  DOWN("button:GB"),
);
flip("group-disabled", (on) =>
  wrap(["button", { className: "group", disabled: on }, "GG", T("group-disabled")]),
);
const marked = (v: string, props: Record<string, unknown>): Tree => [
  "div",
  { ...props, className: "group" },
  T(v),
];
const yesNo = (on: boolean): string => (on ? "yes" : "no");
flip("group-data-[open=yes]", (on) => marked("group-data-[open=yes]", { "data-open": yesNo(on) }));
flip(
  "group-data-open",
  (on) => marked("group-data-open", on ? { "data-open": "" } : {}),
  'data-open=""',
);
flip(
  "group-data-open",
  (on) => marked("group-data-open", on ? { "data-open": "true" } : {}),
  'data-open="true"',
);
flip("group-aria-expanded", (on) => marked("group-aria-expanded", { "aria-expanded": String(on) }));
flip("group-has-data-[on=yes]", (on) => [
  "div",
  { className: "group" },
  ["div", { "data-on": yesNo(on) }, "K"],
  T("group-has-data-[on=yes]"),
]);
flip("group-first", (on) => [
  "div",
  {},
  ...(on ? [] : [["div", {}, "A"] as const]),
  ["div", { className: "group" }, T("group-first")],
]);
flip("group-not-data-[on=yes]", (on) =>
  marked("group-not-data-[on=yes]", { "data-on": yesNo(on) }),
);
flip(
  "group-not-data-[on=yes]",
  (on) => marked("group-not-data-[on=yes]", on ? { "data-on": "yes" } : {}),
  "attribute absent",
);
const peerButton = (v: string): Tree => wrap(["button", { className: "peer" }, "PP"], T(v));
add("peer-hover", fixed(peerButton("peer-hover")), HOVER("PP"));
add("peer-focus", fixed(peerButton("peer-focus")), TAB_AND_BACK);
add("peer-focus-visible", fixed(peerButton("peer-focus-visible")), TABBED);
add("peer-active", fixed(peerButton("peer-active")), DOWN("PP"));
const dataPeer = (on: boolean): Tree => ["div", { className: "peer", "data-on": yesNo(on) }, "K"];
flip("peer-data-[on=yes]", (on) => ["div", {}, dataPeer(on), T("peer-data-[on=yes]")]);
flip(
  "peer-data-[on=yes]",
  (on) => ["div", {}, T("peer-data-[on=yes]"), dataPeer(on)],
  "peer comes after",
);
flip("peer-has-data-[on=yes]", (on) => [
  "div",
  {},
  ["div", { className: "peer" }, ["div", { "data-on": yesNo(on) }, "K"]],
  T("peer-has-data-[on=yes]"),
]);
add("in-focus", fixed(wrap(["button", {}, "GG", T("in-focus")])), TABBED);
add(
  "in-hover",
  fixed(wrap(["button", { "aria-label": "GB" }, "GG", T("in-hover")])),
  HOVER("button:GB"),
);
add(
  "in-focus-within",
  fixed(wrap(["div", {}, ["button", {}, "GG"], T("in-focus-within")])),
  TABBED,
);
flip("in-data-[on=yes]", (on) => [
  "div",
  { "data-on": yesNo(on) },
  ["div", {}, T("in-data-[on=yes]")],
]);
flip(
  "in-data-open",
  (on) => ["div", on ? { "data-open": "" } : {}, T("in-data-open")],
  'data-open=""',
);
const holder = (v: string): Tree => ["div", { className: P(v) }, "TT", ["button", {}, "GG"]];
add("has-focus", fixed(wrap(holder("has-focus"))), TAB_AND_BACK);
add("has-[:focus]", fixed(wrap(holder("has-[:focus]"))), TABBED);
add("has-hover", fixed(wrap(holder("has-hover"))), HOVER("GG"));
flip("has-disabled", (on) =>
  wrap(["div", { className: P("has-disabled") }, "TT", ["button", { disabled: on }, "GG"]]),
);
flip("has-data-[on=yes]", (on) => [
  "div",
  { className: P("has-data-[on=yes]") },
  "TT",
  ["div", {}, ["div", { "data-on": yesNo(on) }, "K"]],
]);
for (const v of ["has-[>[data-on=yes]]", "not-has-data-[on=yes]"]) {
  flip(v, (on) => [
    "div",
    { className: P(v) },
    "TT",
    ["div", { "data-on": yesNo(on !== v.startsWith("not-")) }, "K"],
  ]);
}

// Attributes.
function attribute(v: string, props: (on: boolean) => Record<string, unknown>, tag?: string): void {
  flip(v, (on) => T(v, props(on)), tag);
}
const present = (name: string, value: string) => (on: boolean) => (on ? { [name]: value } : {});
attribute("data-[state=open]", (on) => ({ "data-state": on ? "open" : "closed" }));
attribute(
  "data-[state=open_now]",
  (on) => ({ "data-state": on ? "open now" : "closed" }),
  "value with a space",
);
attribute("data-open", present("data-open", "true"), 'data-open="true"');
attribute("data-open", present("data-open", ""), 'data-open=""');
attribute("data-[size~=lg]", (on) => ({ "data-size": on ? "xl lg" : "xl" }), "word in a list");
attribute("data-[size^=l]", (on) => ({ "data-size": on ? "lg" : "sm" }), "prefix match");
attribute("not-data-[on=yes]", (on) => ({ "data-on": yesNo(on) }), "other value");
attribute("not-data-[on=yes]", present("data-on", "yes"), "attribute absent");
attribute("not-data-open", present("data-open", "true"), "attribute absent");
for (const name of [
  "busy",
  "checked",
  "disabled",
  "expanded",
  "hidden",
  "pressed",
  "readonly",
  "required",
  "selected",
  "invalid",
]) {
  attribute(`aria-${name}`, (on) => ({ [`aria-${name}`]: String(on) }));
}
attribute("aria-[sort=ascending]", (on) => ({ "aria-sort": on ? "ascending" : "none" }));
attribute("[&[data-on=yes]]", (on) => ({ "data-on": yesNo(on) }));
flip(
  "open",
  (on) => [
    "details",
    { className: P("open"), ...(on ? { open: true } : {}) },
    ["summary", {}, "TT"],
  ],
  "details open",
);
attribute("open", (on) => ({ "aria-expanded": String(on) }), "aria-expanded (not CSS)");
for (const v of ["rtl", "ltr"]) flip(v, (on) => ["div", { dir: on ? "rtl" : "ltr" }, T(v)]);

// Structure.
const siblings = (v: string, before: number, after: number): Tree => [
  "div",
  {},
  ...Array.from({ length: before }, () => ["div", {}, "A"] as const),
  T(v),
  ...Array.from({ length: after }, () => ["div", {}, "B"] as const),
];
/** `[before, after]` while the variant holds, then while it does not. */
function place(v: string, on: readonly [number, number], off: readonly [number, number]): void {
  flip(v, (state) => siblings(v, ...(state ? on : off)));
}
place("first", [0, 1], [1, 1]);
place("last", [1, 0], [1, 1]);
place("odd", [2, 1], [1, 1]);
place("even", [1, 1], [2, 1]);
place("not-first", [0, 1], [1, 1]);
place("not-last", [1, 0], [1, 1]);
add("first", fixed(["div", {}, "loose text ", T("first")]), STILL, "after loose text");
add("last", fixed(["div", {}, T("last"), " loose text"]), STILL, "before loose text");
add(
  "odd",
  fixed(["div", {}, "loose text ", ["div", {}, "A"], T("odd")]),
  STILL,
  "after loose text and one element",
);
flip("empty", (on) => [
  "div",
  {},
  ["div", { className: `${P("empty")} w-[9ch] h-4` }, ...(on ? [] : ["K"])],
]);
place("only", [0, 0], [1, 0]);
place("nth-3", [2, 1], [1, 1]);
place("nth-last-2", [1, 1], [1, 0]);
place("first-of-type", [0, 1], [1, 1]);
place("nth-[2n+1]", [2, 1], [1, 1]);

// Children.
const parent = (v: string, on: boolean): Tree => [
  "div",
  { className: P(v), ...(on ? { "data-on": "yes" } : {}) },
  ["div", {}, "TT"],
];
const around = (v: string, child: Tree): Tree => ["div", { className: P(v) }, child];
add("*", fixed(parent("*", false)), STILL);
add("**", fixed(around("**", ["span", {}, "TT"])), STILL);
add(
  "*",
  fixed(around("*", ["div", {}, ["div", { className: "pl-0" }, "TT"]])),
  STILL,
  "grandchild sits inside a styled child",
);
add("[&>*]", fixed(parent("[&>*]", false)), STILL);
add("[&_*]", fixed(parent("[&_*]", false)), STILL);
add("[&>span]", fixed(around("[&>span]", ["span", {}, "TT"])), STILL);
flip("*:data-[on=yes]", (on) => around("*:data-[on=yes]", ["div", { "data-on": yesNo(on) }, "TT"]));
flip("data-[on=yes]:*", (on) => parent("data-[on=yes]:*", on));
add("*:hover", fixed(wrap(around("*:hover", ["button", {}, "TT"]))), HOVER("TT"));
flip("*:first", (on) => [
  "div",
  { className: P("*:first") },
  ...(on ? [] : [["div", {}, "A"] as const]),
  ["div", {}, "TT"],
]);

// Media and environment: one mount per environment, the variant false first.
function environment(v: string, ...environments: Environment[]): void {
  CASES.push({ id: v, tree: () => T(v), environments });
}
const columns = (value: number): Environment => ({ columns: value });
const style = (styleEnvironment: StyleEnvironment): Environment => ({ styleEnvironment });
for (const [v, at] of [
  ["sm", 80],
  ["md", 96],
  ["lg", 128],
  ["xl", 160],
  ["2xl", 192],
  ["min-[50rem]", 100],
] as const) {
  environment(v, columns(at - 1), columns(at));
}
for (const [v, at] of [
  ["max-sm", 80],
  ["max-md", 96],
  ["max-lg", 128],
  ["max-[50rem]", 100],
] as const) {
  environment(v, columns(at), columns(at - 1));
}
environment("sm:max-md", columns(96), columns(95));
environment("not-md", columns(96), columns(95));
environment("[@media(min-width:40rem)]", columns(79), columns(80));
environment("min-[40rem]", columns(60), columns(120));
environment("min-[50rem]:max-[70rem]", columns(80), columns(120));
const light = style({ colorScheme: "light" });
const darkScheme = style({ colorScheme: "dark" });
environment("dark", light, darkScheme);
environment("not-dark", darkScheme, light);
const reduced = style({ reducedMotion: true });
const animated = style({ reducedMotion: false });
environment("motion-safe", reduced, animated);
environment("motion-reduce", animated, reduced);
const plain: Environment = {};
const noColor = style({ noColor: true });
environment("contrast-more", plain, noColor);
environment("contrast-less", plain, plain);
environment("forced-colors", plain, noColor);
environment("not-forced-colors", noColor, plain);
const tall: Environment = { columns: 40, rows: 40 };
const wide: Environment = { columns: 80, rows: 24 };
environment("portrait", wide, tall);
environment("landscape", tall, wide);
environment("print", plain, plain);
// The test terminal always reports a mouse, so only that side of the pointer queries is read.
for (const v of ["pointer-fine", "any-pointer-fine", "pointer-none", "any-pointer-none"]) {
  environment(v, plain);
}
for (const v of ["pointer-coarse", "any-pointer-coarse"]) environment(v, plain, plain);

// Containers and supports.
function container(v: string, off: number, on: number, name = "@container", tag = ""): void {
  add(v, (state) => ["div", { className: `${name} w-[${state ? on : off}ch]` }, T(v)], TOGGLE, tag);
}
container("@xs", 39, 40);
container("@md", 55, 56);
container("@max-md", 56, 55);
container("@min-[20rem]", 39, 40);
container("@sm/main", 47, 48, "@container/main");
add(
  "@sm/main",
  fixed(["div", { className: "@container/other w-[80ch]" }, T("@sm/main")]),
  STILL,
  "other name",
);
add("@md", fixed(["div", { className: "w-[80ch]" }, T("@md")]), STILL, "no container");
for (const v of [
  "supports-[display:grid]",
  "supports-grid",
  "supports-backdrop-filter",
  "supports-[backdrop-filter]",
  "supports-[position:sticky]",
  "supports-[backdrop-filter:blur(1px)]",
  "supports-[(display:grid)_and_(gap:1rem)]",
  "supports-[display:nonsense]",
  "not-supports-[display:grid]",
  "not-supports-[display:nonsense]",
]) {
  add(v, fixed(T(v)), STILL);
}

// Stacked.
add("hover:focus", fixed(wrap(T("hover:focus", {}, "button"))), [
  [],
  [["hover", "TT"]],
  [TAB],
  [AWAY],
]);
add(
  "group-hover:focus",
  fixed(
    wrap([
      "div",
      { className: "group" },
      ["button", {}, "GG"],
      T("group-hover:focus", {}, "button"),
    ]),
  ),
  [[], [["hover", "GG"]], [TAB, TAB]],
);
add("not-first:hover", fixed(wrap(T("not-first:hover", {}, "button"))), HOVER("TT"));
environment(
  "dark:md",
  { columns: 95, styleEnvironment: { colorScheme: "dark" } },
  { columns: 96, styleEnvironment: { colorScheme: "dark" } },
  { columns: 96, styleEnvironment: { colorScheme: "light" } },
);
flip("group-data-[open]", (on) =>
  wrap([
    "div",
    { className: "group", ...(on ? { "data-open": "yes" } : {}) },
    T("group-data-[open]"),
  ]),
);
flip("in-data-[open]", (on) =>
  wrap(["div", on ? { "data-open": "yes" } : {}, T("in-data-[open]")]),
);
CASES.push({
  id: "md:hover",
  tree: fixed(wrap(T("md:hover"))),
  phases: [[], [["hover", "TT"]], [AWAY]],
  columns: 96,
});
add(
  "focus:group-hover",
  fixed(wrap(["div", { className: "group" }, T("focus:group-hover", { tabIndex: 0 })])),
  [[], [["hover", "TT"]], [["click", "TT"]]],
);
