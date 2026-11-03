import type { UIElement } from "@sytui/jsx";
import { COMPONENT_CATALOGUE_METADATA, type ComponentCatalogueMetadata } from "@sytui/spec";
import type { CatalogueComponent } from "../component-types.ts";
import type {
  CatalogueContract,
  CatalogueDefinition,
  CatalogueEventName,
  CatalogueExample,
  CatalogueGroup,
  CatalogueImplementation,
} from "./registry-types.ts";

const componentBindings = new Map<string, CatalogueImplementation>();

/** One order is shared by every first-party component and replacement. */
export const CATALOGUE_RECIPE_PRECEDENCE: CatalogueContract["recipePrecedence"] = [
  "defaultRecipe",
  "className",
  "style",
  "partStyles",
] as const;
Object.freeze(CATALOGUE_RECIPE_PRECEDENCE);

const CATALOGUE_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  Accordion: "Let readers expand only the sections they need from a compact set of content.",
  AgentStream:
    "Follow an agent's ordered activity as entries arrive, with a status and tail-following view.",
  Alert: "Keep an important status message visible in context, distinguished by its severity.",
  AppShell:
    "Frame an application with its shared navigation and working area at the current terminal size.",
  ApprovalQueue:
    "Review pending agent requests together, with a concise empty state when none need attention.",
  AsciiHeading: "Give a section a prominent text heading using terminal-safe block lettering.",
  Avatar:
    "Identify a person with an image or a readable initials fallback, plus optional status markers.",
  Badge: "Add a compact count, status, or label beside the item it describes.",
  Box: "Group related content inside a named region that can be styled as one surface.",
  Breadcrumb:
    "Show the route from a parent location to the current page and let users revisit earlier steps.",
  Button: "Offer a clearly labeled action that users can focus, activate, or disable.",
  Card: "Set one self-contained piece of content apart on a raised surface.",
  CenteredStage: "Keep a focused piece of content centered and within a readable maximum width.",
  Canvas:
    "Draw bounded vector shapes in a reserved box, with an accessible summary for terminals without graphics.",
  Chart:
    "Compare numeric series with a text-first bar chart that remains readable in narrow terminals.",
  Checkbox: "Let users independently turn an option on, off, or into an indeterminate state.",
  CodeBlock:
    "Present source code with optional line numbers, wrapping, and keyboard text selection.",
  Column: "Arrange child content vertically with a consistent gap between items.",
  Combobox:
    "Search or enter a value while choosing from matching options, including asynchronous results.",
  CommandPalette: "Find and run an available command from a searchable, keyboard-driven overlay.",
  CompactActions:
    "Keep a group of actions in a small footprint and reveal the full set when needed.",
  Composer: "Draft and submit a message while showing the current sending or availability state.",
  ConfirmDialog: "Ask for a deliberate confirmation before continuing with a consequential action.",
  ContextMenu:
    "Open actions next to the item they apply to, with keyboard navigation and selection.",
  DataGrid:
    "Browse large, labeled records with column sizing, sorting, filtering, and loading or empty states.",
  DataGridColumnHeader:
    "Label one data-grid column and expose its resize handle when the layout allows it.",
  Dialog: "Bring temporary content or a decision into focus above the current screen.",
  Diff: "Review changes between two versions of text in a compact, line-oriented view.",
  Divider: "Separate adjacent content with a horizontal or vertical rule.",
  DocumentEditor:
    "Edit a document through a controller-backed view with cursor, viewport, and selection state.",
  Drawer:
    "Reveal a side panel for related controls or details without replacing the current screen.",
  Editor: "Edit multiline text with a cursor and explicit save or cancel actions.",
  EmptyState:
    "Explain why a collection has no content and point readers toward a useful next step.",
  FailureState:
    "Explain that content could not be loaded and show the available recovery guidance.",
  Focusable: "Make a content region a deliberate stop in keyboard focus and navigation.",
  Form: "Group related controls as one form with a shared accessible label.",
  FormField: "Pair a control with its label, instructions, and current validation feedback.",
  Gauge:
    "Show where a value sits within a bounded range, with optional thresholds and a readable summary.",
  Grid: "Place children in a two-dimensional layout that can adapt its visible rows and columns to the viewport.",
  Icon: "Show a small bundled symbol that follows the text color and degrades to a glyph or label.",
  Image:
    "Show an image within terminal-cell bounds, with readable fallbacks for loading or decoding failures.",
  Input:
    "Collect short or multiline text with a visible cursor, selection, and optional validation feedback.",
  Inspector: "Present structured values as labeled details, grouped into scannable sections.",
  KeyHint:
    "Show a command's shortcut and whether that shortcut is available in the current environment.",
  KeyboardLegend:
    "List the shortcuts relevant to the current screen, with room for command inspection.",
  Keymap: "Search and inspect the commands and key bindings available to the application.",
  List: "Present a collection as individually selectable items with keyboard navigation.",
  LoadingState: "Keep the user informed while content is being fetched or prepared.",
  LogViewer:
    "Inspect a bounded, searchable stream of log entries with filters, selection, and tail following.",
  Markdown:
    "Render Markdown as terminal content, including incrementally arriving source when needed.",
  Menu: "Offer a labeled set of actions or choices that users can navigate and select.",
  Meter: "Show progress toward a known measurement such as storage use or a quota.",
  Navbar: "Arrange shared navigation or actions across the top of an application view.",
  Overlay: "Place a child surface above the current layout at a chosen stacking layer.",
  Pagination:
    "Move through a multi-page result set and expose the current page and available range.",
  Panel: "Give a related set of content a labeled surface within the page.",
  Popover: "Reveal a small contextual surface while keeping the surrounding screen in view.",
  ProcessView: "Inspect a process session alongside its output and lifecycle state.",
  Progress: "Communicate how much of a task is complete, or that its duration is not yet known.",
  PromptCompletion: "Offer matching completions as a user types a prompt.",
  PromptHistory: "Recall an earlier prompt without leaving the active composition flow.",
  PromptTools: "Bring prompt completion and history controls together beside a prompt editor.",
  QRCode:
    "Encode short text or a link as a terminal-renderable QR pattern with an error-correction level.",
  QuestionQueue: "Track agent questions awaiting an answer alongside questions already handled.",
  Radio: "Choose one value from a set of mutually exclusive options.",
  RadioGroup:
    "Present related mutually exclusive choices together with a single current selection.",
  ResizableRegion:
    "Let users resize one side of a region while respecting its minimum and maximum size.",
  ResponsiveShell:
    "Keep navigation and page content usable by switching layout when terminal width is tight.",
  RichText: "Render styled text runs while retaining selection and search highlighting.",
  RichTextBlocks: "Display a sequence of rich text blocks as one readable document or list.",
  Row: "Arrange child content horizontally with a consistent gap between items.",
  ScrollArea: "Give oversized content a viewport with independent horizontal and vertical offsets.",
  ScrollBar:
    "Show and control a content viewport's position, including keyboard or pointer dragging.",
  ScrollBarCorner: "Fill the junction where horizontal and vertical scroll bars meet.",
  SecretInput:
    "Accept sensitive text while controlling when it is revealed and whether it can be copied.",
  SegmentedControl: "Switch between a small set of related modes without opening a separate menu.",
  Select:
    "Choose one or more values from a navigable list, with optional filtering and loading states.",
  Sheet: "Bring a focused panel in from an edge for a temporary task or detail view.",
  Sidebar: "Keep secondary navigation alongside the main view, with an expandable width.",
  Slider: "Choose a numeric value along a bounded range using keyboard-friendly increments.",
  Spacer: "Use leftover layout space to push neighboring content apart.",
  Sparkline: "Summarize a numeric series as a compact trend that fits beside related data.",
  Spinner: "Signal that an operation is active when its completion cannot be measured yet.",
  SplitPane: "Divide a workspace into panes that users can resize to suit the task.",
  Stack: "Arrange child surfaces along a chosen direction with a shared gap.",
  StatusBar:
    "Keep concise status information and common actions visible along an application edge.",
  StatusState:
    "Use one consistent region to present empty, loading, and failure outcomes for content.",
  StructuredToolParts: "Follow the named parts of a structured tool call as they stream into view.",
  Switch: "Turn a setting on or off when the change takes effect immediately.",
  Table: "Read rows and columns in a bounded viewport with optional sticky headers and columns.",
  Tabs: "Switch among related panels while keeping their shared context on screen.",
  TerminalSurface:
    "Embed a terminal session with its live frame, scrollback, and exit or error state.",
  Text: "Render short copy with a semantic tone or text treatment appropriate to its role.",
  ThemePicker: "Browse available themes and apply one to the current interface.",
  ThemePreview: "Preview a theme against the active terminal environment before choosing it.",
  Toast: "Announce a brief status update without interrupting the current task.",
  ToastStack: "Keep several active notifications together and manage their limited screen space.",
  Tooltip: "Reveal a short explanation beside its trigger when more context is useful.",
  Transcript:
    "Read a long conversation or event history from a bounded, controller-managed window.",
  Tree: "Navigate hierarchical items while preserving their parent-child relationships.",
  VirtualizedList:
    "Render only the visible window of a large collection while retaining item selection.",
  WhichKey: "Show valid follow-up shortcuts after a key prefix has been entered.",
});

function catalogueDescription(name: string): string {
  const description = CATALOGUE_DESCRIPTIONS[name];
  if (description === undefined) throw new Error(`catalogue description is missing: ${name}`);
  return description;
}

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
  id = "default",
  title = name,
): CatalogueExample {
  const render = asComponent(implementation);
  return Object.freeze({
    id,
    title,
    source,
    props: Object.freeze({ ...props }),
    render: () => render(renderPropsFactory?.() ?? renderProps),
  });
}

export function definition(
  implementation: unknown,
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
  examples: readonly CatalogueExample[],
  aliases: readonly string[] = [],
  contract?: CatalogueContract,
): CatalogueDefinition {
  return Object.freeze({
    component: asComponent(implementation),
    description: catalogueDescription(name),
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
  exampleSource?: string,
): CatalogueDefinition {
  return definition(
    implementation,
    name,
    group,
    props,
    states,
    [
      example(
        implementation,
        name,
        exampleSource ?? renderExampleSource(name, sampleProps),
        sampleProps,
        renderProps,
        renderPropsFactory,
      ),
    ],
    aliases,
    contract,
  );
}

function renderExampleSource(name: string, props: Readonly<Record<string, unknown>>): string {
  const attributes = Object.entries(props)
    .filter(([, value]) => value !== undefined)
    .map(([prop, value]) => ` ${prop}={${JSON.stringify(value)}}`)
    .join("");
  return `<${name}${attributes} />`;
}

/** Build the stable metadata used by the public catalogue manifest. */
export function createCatalogueContract(
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
): CatalogueContract {
  const metadata = COMPONENT_CATALOGUE_METADATA.find((entry) => entry.name === name);
  if (metadata !== undefined) return contractFromMetadata(metadata);

  const partNames = defaultParts(props);
  const dataAttributes = [
    "data-part",
    "data-state",
    ...states.filter((state) => state !== "default").map((state) => dataAttribute(state)),
  ];
  const eventNames = defaultEvents(group, props, states);
  const semantics = defaultSemantics(group);
  return Object.freeze({
    parts: Object.freeze([...new Set(partNames)]),
    states: Object.freeze([...new Set(states)]),
    dataAttributes: Object.freeze([...new Set(dataAttributes)]),
    events: Object.freeze([...new Set(eventNames)]),
    semantics: Object.freeze([...new Set(semantics)]),
    defaultRecipe: null,
    recipePrecedence: CATALOGUE_RECIPE_PRECEDENCE,
  });
}

/** Retain the generated contract while correcting its lifecycle state projection. */
export function withCatalogueStateMetadata(
  name: string,
  group: CatalogueGroup,
  props: readonly string[],
  states: readonly string[],
  dataAttributes: readonly string[],
): CatalogueContract {
  const contract = createCatalogueContract(name, group, props, states);
  return Object.freeze({
    ...contract,
    states: Object.freeze([...states]),
    dataAttributes: Object.freeze([...dataAttributes]),
  });
}

function contractFromMetadata(metadata: ComponentCatalogueMetadata): CatalogueContract {
  return Object.freeze({
    parts: Object.freeze([...metadata.parts]),
    states: Object.freeze([...metadata.states]),
    dataAttributes: Object.freeze([...metadata.dataAttributes]),
    events: Object.freeze([...metadata.events]),
    semantics: Object.freeze([...metadata.semantics]),
    defaultRecipe: metadata.recipes.default,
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
