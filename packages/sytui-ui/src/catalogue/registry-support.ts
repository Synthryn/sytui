import type { UIElement } from "@sytui/jsx";
import type { CatalogueComponent } from "../component-types.ts";
import type {
  CatalogueContract,
  CatalogueDefinition,
  CatalogueEventName,
  CatalogueExample,
  CatalogueGroup,
  CatalogueImplementation,
} from "./registry-types.ts";
import type { UIThemeRecipeName } from "../theme.ts";

const componentBindings = new Map<string, CatalogueImplementation>();

/** One order is shared by every first-party component and replacement. */
export const CATALOGUE_RECIPE_PRECEDENCE: CatalogueContract["recipePrecedence"] = [
  "defaultRecipe",
  "className",
  "style",
  "partStyles",
] as const;
Object.freeze(CATALOGUE_RECIPE_PRECEDENCE);

const DEFAULT_RECIPES: Readonly<Partial<Record<string, UIThemeRecipeName>>> = Object.freeze({
  Button: "ui-button",
  Input: "ui-input",
  Radio: "ui-radio",
  Checkbox: "ui-checkbox",
  Switch: "ui-switch",
  Slider: "ui-status",
  SecretInput: "ui-input",
  Menu: "ui-menu",
  Progress: "ui-status",
  LoadingState: "ui-status-loading",
  FailureState: "ui-status-failure",
  EmptyState: "ui-status-empty",
});

const SEMANTICS: Readonly<
  Partial<Record<string, readonly CatalogueContract["semantics"][number][]>>
> = Object.freeze({
  AppShell: ["application"],
  Button: ["button"],
  Input: ["textbox"],
  Radio: ["radio"],
  Checkbox: ["checkbox"],
  Avatar: ["region"],
  Combobox: ["combobox", "textbox", "dialog", "listbox", "option", "status"],
  RadioGroup: ["region", "radio"],
  Select: ["region", "menu", "list", "listitem", "button", "listbox", "option", "status"],
  Image: ["region"],
  Transcript: ["log", "listitem", "status", "region"],
  Switch: ["switch"],
  Slider: ["region"],
  Tabs: ["region", "tablist", "tab", "tabpanel"],
  List: ["list", "listitem"],
  Tree: ["tree", "treeitem"],
  Table: ["grid", "region", "row", "columnheader", "cell", "separator", "status"],
  FormField: ["region", "status"],
  Dialog: ["dialog"],
  Popover: ["dialog", "region"],
  Toast: ["status"],
  ToastStack: ["status", "list", "listitem"],
  Badge: ["status", "button"],
  Drawer: ["menu", "region"],
  Sheet: ["dialog", "menu", "region"],
  Tooltip: ["button", "status"],
  CommandPalette: [
    "dialog",
    "listbox",
    "option",
    "status",
    "textbox",
    "list",
    "listitem",
    "region",
  ],
  Keymap: ["region", "list", "listitem", "textbox", "status"],
  KeyHint: ["status"],
  StatusBar: ["status", "button"],
  StatusState: ["status"],
  ResizableRegion: ["region", "separator"],
  ScrollBar: ["region", "separator"],
  CodeBlock: ["region"],
  LogViewer: ["log", "listitem", "status"],
  Media: ["region"],
  Gauge: ["progressbar"],
  ProcessView: ["region", "status", "toolbar", "log", "listitem"],
  TerminalSurface: ["region", "row", "cell", "status"],
  RichTextBlocks: ["document", "list", "listitem", "region"],
  Sparkline: ["chart"],
  Chart: ["chart", "listitem", "status"],
  DataGrid: ["grid", "region", "row", "columnheader", "cell", "separator", "status"],
});

const PARTS: Readonly<Partial<Record<string, readonly string[]>>> = Object.freeze({
  Grid: ["root", "row", "cell", "item"],
  Button: ["root", "content"],
  Composer: ["root", "editor", "actions", "status", "tools", "tool", "attachments"],
  Input: ["root", "input"],
  Checkbox: ["root", "content"],
  Avatar: ["root", "image", "fallback", "status", "badge"],
  Combobox: [
    "root",
    "query",
    "input",
    "content",
    "item",
    "empty",
    "loading",
    "error",
    "popover",
    "panel",
    "backdrop",
  ],
  RadioGroup: ["root", "group", "item", "indicator", "label"],
  Switch: ["root", "track", "thumb", "label"],
  Slider: ["root", "track", "fill", "thumb", "value"],
  Select: [
    "root",
    "trigger",
    "triggerContent",
    "content",
    "clear",
    "popover",
    "panel",
    "options",
    "item",
    "group",
    "backdrop",
    "error",
  ],
  Image: ["root", "content", "placeholder"],
  Tabs: ["root", "tablist", "tab", "tabpanel"],
  List: ["root", "item"],
  Tree: ["root", "node", "disclosure", "indent", "icon", "label", "empty"],
  SplitPane: ["root", "primary", "divider", "secondary"],
  Table: ["root", "header", "body", "row", "cell", "separator", "empty", "loading"],
  FormField: [
    "root",
    "label",
    "control",
    "description",
    "help",
    "error",
    "warning",
    "success",
    "pending",
  ],
  VirtualizedList: ["root", "viewport", "item", "placeholder"],
  Dialog: ["root", "overlay", "content", "backdrop", "title", "description", "close"],
  Popover: ["root", "content", "backdrop"],
  Toast: ["root", "content", "title", "message", "description", "dismiss"],
  ToastStack: ["root", "item", "toast", "content", "dismiss"],
  Badge: ["root", "icon", "label", "count", "remove"],
  Drawer: ["root", "content", "backdrop"],
  Sheet: ["root", "content", "backdrop"],
  Tooltip: ["root", "content"],
  CommandPalette: ["root", "query", "list", "group", "item", "shortcut", "empty"],
  KeyHint: ["root", "key", "separator", "unavailable"],
  StatusBar: ["root", "left", "center", "right", "item", "value", "separator", "overflow"],
  StatusState: ["root", "message", "description"],
  ResizableRegion: ["root", "content", "handle"],
  ScrollBar: ["root", "track", "thumb", "corner"],
  CodeBlock: ["root", "line", "lineNumber", "token"],
  Gauge: ["root"],
  ProcessView: [
    "root",
    "status",
    "controls",
    "control",
    "cancel",
    "restart",
    "output",
    "empty",
    "error",
  ],
  TerminalSurface: ["root"],
  RichTextBlocks: ["root", "paragraph", "list", "item", "marker", "quote"],
  Sparkline: ["root", "plot", "summary"],
  Chart: [
    "root",
    "plot",
    "axes",
    "axis",
    "ticks",
    "tick",
    "line",
    "bar",
    "area",
    "series",
    "legend",
    "summary",
    "fallback",
    "target",
    "focus",
    "selection",
    "tooltip",
  ],
});

const EVENTS: Readonly<Partial<Record<string, readonly CatalogueEventName[]>>> = Object.freeze({
  Button: ["activate", "focus", "blur"],
  FormField: ["focus", "blur", "change"],
  Input: ["focus", "blur", "input", "change"],
  Checkbox: ["activate", "focus", "blur", "change"],
  Avatar: ["update"],
  Combobox: ["open", "close", "focus", "blur", "input", "change", "select"],
  RadioGroup: ["activate", "focus", "blur", "select", "change"],
  Switch: ["activate", "focus", "blur", "change"],
  Slider: ["activate", "focus", "blur", "change"],
  Select: ["open", "close", "focus", "blur", "select", "change"],
  Image: ["update"],
  Transcript: ["focus", "blur", "select", "scroll", "update"],
  Tabs: ["focus", "blur", "select", "change"],
  List: ["focus", "blur", "select", "scroll"],
  Tree: ["focus", "blur", "select", "scroll", "change"],
  SplitPane: ["focus", "blur", "change"],
  Dialog: ["open", "close", "focus"],
  Popover: ["open", "close", "focus"],
  Toast: ["open", "close", "focus", "activate"],
  ToastStack: ["update", "close", "focus", "activate"],
  Badge: ["activate", "focus", "blur"],
  Drawer: ["open", "close", "focus"],
  Sheet: ["open", "close", "focus"],
  Tooltip: ["open", "close", "focus"],
  CommandPalette: ["open", "close", "focus", "input", "change", "select", "activate"],
  ProcessView: ["update", "activate", "focus", "blur"],
  TerminalSurface: ["focus", "blur", "input", "change", "scroll"],
  KeyHint: [],
  StatusBar: ["update", "activate"],
  StatusState: ["update"],
  ResizableRegion: ["focus", "blur", "change"],
  ScrollBar: ["focus", "blur", "change", "scroll"],
});

export function registerCatalogueComponents(components: Readonly<Record<string, unknown>>): void {
  for (const [name, implementation] of Object.entries(components)) {
    componentBindings.set(name, asComponent(implementation));
  }
}

export function deferredComponent(name: string): CatalogueImplementation {
  return (props: unknown): UIElement => {
    const implementation = componentBindings.get(name);
    if (implementation === undefined) throw new Error(`catalogue component ${name} is unavailable`);
    return implementation(props);
  };
}

export function asComponent(value: unknown): CatalogueImplementation {
  if (typeof value !== "function") throw new Error("catalogue component must be callable");
  return (props: unknown): UIElement => {
    const result: unknown = Reflect.apply(value, undefined, [props]);
    if (!isUIElement(result)) throw new Error("catalogue component returned an invalid element");
    return result;
  };
}

function isUIElement(value: unknown): value is UIElement {
  if (typeof value !== "object" || value === null) return false;
  if (!("kind" in value) || !("key" in value) || !("props" in value) || !("children" in value)) {
    return false;
  }
  return typeof value.kind === "string" && (typeof value.key === "string" || value.key === null);
}

export function example(
  implementation: unknown,
  name: string,
  source: string,
  props: Readonly<Record<string, unknown>>,
  renderProps: unknown = props,
  renderPropsFactory?: () => unknown,
): CatalogueExample {
  const render = asComponent(implementation);
  return Object.freeze({
    id: "default",
    title: name,
    source,
    props: Object.freeze({ ...props }),
    render: () => render(renderPropsFactory?.() ?? renderProps),
  });
}

export function definition(
  implementation: unknown,
  name: string,
  group: CatalogueGroup,
  description: string,
  props: readonly string[],
  states: readonly string[],
  examples: readonly CatalogueExample[],
  aliases: readonly string[] = [],
  contract?: CatalogueContract,
): CatalogueDefinition {
  return Object.freeze({
    component: asComponent(implementation),
    description,
    examples: Object.freeze([...examples]),
    group,
    name,
    props: Object.freeze([...props]),
    states: Object.freeze([...states]),
    aliases: Object.freeze([...aliases]),
    contract: contract ?? createCatalogueContract(name, group, props, states),
  });
}

export function component<Props extends object>(
  implementation: CatalogueComponent<Props> | CatalogueImplementation,
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
  renderProps: unknown,
  sampleProps: Readonly<Record<string, unknown>> = {},
  aliases: readonly string[] = [],
  renderPropsFactory?: () => unknown,
  contract?: CatalogueContract,
): CatalogueDefinition {
  return definition(
    implementation,
    name,
    group,
    `${name} component.`,
    props,
    states,
    [example(implementation, name, `<${name} />`, sampleProps, renderProps, renderPropsFactory)],
    aliases,
    contract,
  );
}

/** Build the stable metadata used by the public catalogue manifest. */
export function createCatalogueContract(
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
): CatalogueContract {
  const partNames = PARTS[name] ?? defaultParts(props);
  const dataAttributes = [
    "data-part",
    "data-state",
    ...states.filter((state) => state !== "default").map((state) => dataAttribute(state)),
  ];
  const eventNames = EVENTS[name] ?? defaultEvents(group, props, states);
  const semantics = SEMANTICS[name] ?? defaultSemantics(group);
  return Object.freeze({
    parts: Object.freeze([...new Set(partNames)]),
    states: Object.freeze([...new Set(states)]),
    dataAttributes: Object.freeze([...new Set(dataAttributes)]),
    events: Object.freeze([...new Set(eventNames)]),
    semantics: Object.freeze([...new Set(semantics)]),
    defaultRecipe: DEFAULT_RECIPES[name] ?? null,
    recipePrecedence: CATALOGUE_RECIPE_PRECEDENCE,
  });
}

function defaultParts(props: readonly string[]): readonly string[] {
  const parts = ["root"];
  if (props.includes("children")) parts.push("content");
  if (props.some((prop) => ["items", "rows", "entries", "points", "panes"].includes(prop))) {
    parts.push("item");
  }
  return parts;
}

function defaultEvents(
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
): readonly CatalogueEventName[] {
  const events: CatalogueEventName[] = [];
  if (group === "forms" || group === "navigation" || group === "overlays") {
    events.push("focus", "blur");
  }
  if (props.includes("items") || props.includes("rows") || props.includes("selectedId")) {
    events.push("select");
  }
  if (props.includes("open")) events.push("open", "close");
  if (props.includes("value")) events.push("change");
  if (states.some((state) => ["loading", "failure"].includes(state))) events.push("update");
  return events;
}

function defaultSemantics(
  group: CatalogueGroup,
): readonly CatalogueContract["semantics"][number][] {
  switch (group) {
    case "forms":
      return ["region"];
    case "navigation":
      return ["list"];
    case "overlays":
      return ["dialog"];
    case "feedback":
      return ["status"];
    case "agent":
      return ["log"];
    case "layout":
    case "content":
    case "data":
      return ["region"];
  }
}

function dataAttribute(value: string): string {
  return `data-${value
    .replace(/([a-z])([A-Z])/gu, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/gu, "-")
    .toLowerCase()}`;
}
