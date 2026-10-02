import { renderNative } from "../helpers.ts";
import {
  accessibility,
  createAccessibilitySnapshot,
  DEFAULT_THEME,
  createThemeProvider,
  defineTheme,
  openAccessibilityView,
  type AccessibilitySourceNode,
} from "@sytui/core";
import {
  admitComponentHost,
  runnerBudget,
  type ComponentHostPolicy,
  type ComponentManifest,
} from "@sytui/extension-host";
import {
  computeDeclarativePackageDigest,
  loadDeclarativePackage,
  parseAppLocalComponentSlotScope,
  type DeclarativeManifest,
  type DeclarativePackageResources,
} from "@sytui/extension-sdk";
import { SYTUI_CORE_REVISION, type ResourceProfile, type SemanticState } from "@sytui/spec";
import { jsx, Text as NativeText, View, type UIElement } from "@sytui/jsx";
import {
  createSytuiAuthAdapter,
  createSytuiExternalEditorAdapter,
  createSytuiSettingsForm,
  createSytuiSettingsSource,
  runApp,
  staticSource,
  type SytuiAdapterResult,
  type SytuiAuthSnapshot,
} from "sytui";
import {
  NATIVE_TEST_CAPTURE_SCHEMA,
  createNativeTestHarness,
  createRenderDiagnostic,
  redactJsonValue,
  redactText,
  renderComponent,
  serializeRenderDiagnostic,
} from "@sytui/testing";
import {
  Accordion,
  AgentStream,
  Alert,
  AppShell,
  ApprovalQueue,
  Badge,
  Breadcrumb,
  Button,
  Chart,
  Checkbox,
  CodeBlock,
  CommandPalette,
  Composer,
  ConfirmDialog,
  DataGrid,
  Diff,
  Divider,
  Editor,
  Form,
  FormField,
  Image,
  Inspector,
  Input,
  List,
  LoadingState,
  LogViewer,
  Markdown,
  Media,
  Menu,
  Meter,
  Panel,
  Progress,
  QuestionQueue,
  Radio,
  RadioGroup,
  RichText,
  Select,
  SecretInput,
  SplitPane,
  Stack,
  StatusBar,
  Table,
  Tabs,
  Text,
  Toast,
  Tooltip,
  Tree,
  createActionRegistry,
  createMediaCapabilityHandoff,
  createMediaSource,
  createExtensionScope,
  CATALOGUE,
  UI_THEME_PRESETS,
  verifyCatalogueHash,
  withUIThemeGlyphs,
  type DataGridCellRenderer,
  type DataGridColumnDefinition,
  type DataGridColumnStateInput,
  type DataGridRow,
  type DataGridStateInput,
} from "@sytui/ui";

const theme = defineTheme({ ...DEFAULT_THEME, id: "product-recipes" });
const chartTheme = withUIThemeGlyphs(UI_THEME_PRESETS.dark);
const provider = createThemeProvider(theme);
const actions = createActionRegistry();
actions.register("project.build", ({ inputRoute }) => {
  if (inputRoute === "keyboard" || inputRoute === "pointer") return;
});

const signedOut: SytuiAuthSnapshot = {
  status: "signed-out",
  principal: null,
  revision: 0,
  error: null,
};
const authAdapter = createSytuiAuthAdapter({
  initial: signedOut,
  onAction: (action, snapshot) =>
    action.type === "login"
      ? {
          outcome: "completed" as const,
          snapshot: {
            status: "signed-in" as const,
            principal: { id: "product-user", label: "Product user" },
            revision: snapshot.revision + 1,
            error: null,
          },
        }
      : { outcome: "completed" as const },
});
const authReceipt = authAdapter.dispatch({ type: "login", requestId: "product-login" });

interface ProductSettings {
  readonly compact: boolean;
  readonly profile: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const settingsCodec = {
  parse(value: unknown): SytuiAdapterResult<ProductSettings> {
    if (
      !isRecord(value) ||
      typeof value.compact !== "boolean" ||
      typeof value.profile !== "string"
    ) {
      return {
        ok: false,
        error: {
          code: "PRODUCT_SETTINGS_INVALID",
          message: "product settings are invalid",
          remedy: "provide compact and profile settings",
          redacted: true,
        },
      };
    }
    return { ok: true, value: { compact: value.compact, profile: value.profile } };
  },
};
const settingsSource = createSytuiSettingsSource<ProductSettings>({
  codec: settingsCodec,
  initialValues: { compact: false, profile: "default" },
});
const settingsForm = createSytuiSettingsForm<ProductSettings>({
  source: settingsSource,
  fields: [
    {
      key: "profile",
      kind: "text",
      label: "Profile",
      parse: (input: string) => ({ ok: true as const, value: input }),
    },
    {
      key: "compact",
      kind: "boolean",
      label: "Compact",
      parse: (input: string) => ({ ok: true as const, value: input === "true" }),
    },
  ],
  onSubmit: () => undefined,
});
const settingsField = settingsForm.setField("profile", "fast");
const settingsSubmit = settingsForm.submit();

const externalEditorAdapter = createSytuiExternalEditorAdapter((request) => ({
  outcome: "completed" as const,
  content: `${request.content}\nupdated`,
}));
const externalEditorReceipt = externalEditorAdapter.handoff({
  requestId: "product-editor",
  filePath: "/tmp/product.md",
  content: "draft",
  mode: "save",
});

const mediaSource = createMediaSource({ mimeType: "image/png", data: "iVBORw0KGgo=" });
const mediaBounds = { columns: 4, rows: 2 } as const;
const mediaHandoff = createMediaCapabilityHandoff({
  capabilities: { images: true, maxPayloadBytes: 128, maxPixels: 256 },
  acquire: (request) => ({ id: `product-media/${request.generation}`, release: () => undefined }),
});
const mediaLease = mediaHandoff.acquire(mediaSource, mediaBounds, "1");
const deniedMediaHandoff = createMediaCapabilityHandoff({
  capabilities: { images: false },
  acquire: () => {
    throw new Error("disabled media must not acquire");
  },
});
const deniedMediaLease = deniedMediaHandoff.acquire(mediaSource, mediaBounds, "1");

const testingRenderer = renderComponent(
  () => View({ children: NativeText({ text: "product diagnostic" }) }),
  { viewport: { columns: 20, rows: 4 } },
);
const renderDiagnostic = createRenderDiagnostic(testingRenderer.output);
const serializedRenderDiagnostic = serializeRenderDiagnostic(testingRenderer.output);
const nativeHarness = createNativeTestHarness({
  initialMicros: "0",
  viewport: { columns: 20, rows: 4 },
});
nativeHarness.terminal.text("ready");
const nativeCapture = await nativeHarness.capture();
const redactedJson = redactJsonValue({ class: "semantic", secret: "password=hunter2" });
const redactedText = redactText("Bearer product-token");

const catalogueRecipes: readonly UIElement[] = CATALOGUE.flatMap((entry) => {
  const example = entry.examples[0];
  return example === undefined ? [] : [example.render()];
});
const catalogueIsIntact = verifyCatalogueHash();
const weeklyBuilds = Chart({
  label: "weekly builds",
  className: "w-full bg-surface border-border",
  width: 32,
  profile: "ascii",
  series: [
    {
      id: "builds",
      label: "Builds",
      kind: "bar",
      points: [
        { id: "mon", label: "Mon", value: 12 },
        { id: "tue", label: "Tue", value: 18 },
        { id: "wed", label: "Wed", value: 9 },
        { id: "thu", label: "Thu", value: 21 },
      ],
    },
  ],
});
const launchWeeklyBuilds = () => runApp({ source: staticSource(weeklyBuilds), theme: chartTheme });

const editableGridColumns = [
  { id: "name", label: "Name", width: 18 },
  { id: "state", label: "State", width: 13 },
] as const satisfies readonly DataGridColumnDefinition[];
const editableGridRows: readonly DataGridRow[] = [
  { id: "build", cells: { name: "build", state: "ready" } },
  { id: "test", cells: { name: "tests", state: "running" } },
];
const editableGridState: DataGridStateInput = { activeId: "build", selectedId: "build" };
const editableGridColumnState: DataGridColumnStateInput = {
  order: ["name", "state"],
  widths: { name: 18, state: 13 },
};
const editableGridCellRenderer: DataGridCellRenderer = (value, cell) => {
  const rowId = String(cell.row.id);
  return Button({
    commandId: `jobs.cell.select.${rowId}.${cell.column.id}`,
    label: `Select ${cell.column.label} for ${rowId}`,
    children: typeof value === "string" ? value : "",
  });
};

const componentRecipes: readonly UIElement[] = [
  AppShell({
    id: "product-app",
    columns: 20,
    sidebar: Menu({ items: [{ id: "home", label: "Home" }] }),
    children: Stack({
      children: [
        Panel({ label: "summary", children: Text({ text: "ready" }) }),
        Breadcrumb({ items: [{ id: "home", label: "Home" }] }),
        Button({ label: "Build", commandId: "project.build", children: Text({ text: "Build" }) }),
        CommandPalette({ open: false, items: [], query: "" }),
        Input({ label: "Filter", value: "" }),
        Editor({ label: "Notes", value: "draft", columns: 20 }),
        Checkbox({ label: "Keep open", checked: true }),
        Radio({ label: "Fast", checked: true }),
        RadioGroup({
          label: "Mode",
          items: [{ id: "fast", label: "Fast", selected: true }],
        }),
        SecretInput({ label: "Token", value: "hidden" }),
        Select({
          label: "Branch",
          items: [{ id: "main", label: "main", selected: true }],
          open: false,
        }),
        Tabs({ label: "Sections", items: [{ id: "overview", label: "Overview" }] }),
        List({ label: "Files", items: [{ id: "readme", label: "README.md" }] }),
        Table({
          label: "Jobs",
          columns: [{ id: "name", label: "Name" }],
          rows: [{ id: "build", cells: ["build"] }],
        }),
        Tree({ items: [{ id: "src", label: "src", expanded: true, children: [] }] }),
        RichText({ runs: [{ text: "complete", tone: "success" }] }),
        Markdown({ source: "# Product\n\nDocumentation" }),
        CodeBlock({ code: "const ready = true;", language: "ts" }),
        Diff({ before: ["old"], after: ["new"], columns: 20 }),
        weeklyBuilds,
        DataGrid({
          label: "Editable jobs",
          columns: editableGridColumns,
          rows: editableGridRows,
          activeId: editableGridState.activeId ?? "build",
          selectedId: editableGridState.selectedId ?? "build",
          columnState: editableGridColumnState,
          navigation: false,
          renderCell: editableGridCellRenderer,
          viewportColumns: 20,
        }),
        Progress({ label: "Progress", value: 1, columns: 20 }),
        Meter({ label: "Capacity", value: 1, min: 0, max: 2 }),
        LogViewer({ label: "Logs", lines: ["ready"], columns: 20 }),
        AgentStream({ label: "Agent", entries: [], columns: 20 }),
        ApprovalQueue({ label: "Approvals", requests: [] }),
        QuestionQueue({ label: "Questions", pending: [], history: [], columns: 20 }),
        Composer({ label: "Message", value: "draft", columns: 20 }),
        Form({ label: "Settings", children: FormField({ label: "Name" }) }),
        Alert({ label: "Notice", message: "ready" }),
        Toast({ label: "Saved", message: "ready" }),
        ConfirmDialog({ label: "Confirm", message: "Continue?", open: true }),
        LoadingState({ label: "Loading" }),
        Badge({ label: "State", children: "ready" }),
        Divider({ label: "Divider" }),
        Accordion({
          label: "Details",
          items: [{ id: "details", label: "Details", content: Text({ text: "ready" }) }],
        }),
        Tooltip({ id: "hint", label: "Hint", content: "ready" }),
        SplitPane({
          label: "Preview",
          panes: [Text({ text: "left" }), Text({ text: "right" })],
          columns: 20,
        }),
        Inspector({ label: "Inspect", items: [{ id: "status", label: "status", value: "ready" }] }),
        Media({
          alt: "preview unavailable",
          bounds: mediaBounds,
          capabilities: mediaHandoff.capabilities,
          generation: "1",
          ...(mediaLease === null ? {} : { lease: mediaLease }),
          source: mediaSource,
        }),
        Image({ alt: "image unavailable", bounds: { columns: 2, rows: 1 } }),
      ],
    }),
    statusBar: StatusBar({ items: [{ id: "state", label: "State", value: "ready" }] }),
  }),
  View({ children: NativeText({ text: provider.token("accent") }) }),
];

const extensionScope = createExtensionScope({
  maxSlots: 2,
  fallback: "extension unavailable",
  viewport: { columns: 20, rows: 4 },
});
const customCell = extensionScope.customCell("status", (value: string) => Text({ text: value }));
const richRun = extensionScope.richRun("label", (value: string) => ({ text: value }));
const extensionRecipes: readonly UIElement[] = [
  customCell({ value: "ready", maxWidth: 10 }),
  richRun({ value: "ready", maxWidth: 10 }),
];
extensionScope.dispose();

const themedTitle = jsx(Text, {
  text: "SyTUI",
  glyph: provider.glyph("selection"),
  style: { paint: { foreground: provider.token("accent") } },
});
const renderedProduct = renderNative(View({ children: [themedTitle, ...componentRecipes] }), {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 20, rows: 8 },
});

const semanticState: SemanticState = {
  checked: null,
  disabled: false,
  expanded: null,
  selected: false,
};
const accessibilityNode: AccessibilitySourceNode = {
  id: 1n,
  parentId: null,
  role: "status",
  name: "build status",
  description: "current build state",
  state: semanticState,
  text: "ready",
  bounds: { column: 0, row: 0, width: 10, height: 1 },
};
const accessibilitySnapshot = createAccessibilitySnapshot({
  sessionGeneration: 1n,
  revision: 1n,
  focusedNodeId: 1n,
  nodes: [accessibilityNode],
});
const accessibilityView = accessibilitySnapshot.ok
  ? openAccessibilityView(accessibilitySnapshot.value, { maxLines: 4 })
  : accessibilitySnapshot;
const accessibilityShortcut = accessibility.openView;

const resourceProfile: ResourceProfile = {
  profileId: "product:0.1",
  revision: "0.1",
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  executionMicros: 1000,
  hostCallMicros: 500,
  messageBytes: 4096,
  sceneNodes: 8,
  sceneDepth: 8,
  pendingTasks: 2,
  eventsPerSecond: 8,
  outputBytes: 100_000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
};
const declarativeResources: DeclarativePackageResources = {
  themes: [
    {
      id: "default",
      mode: "adaptive",
      tokenSetId: "base",
      recipeIds: ["surface"],
      iconSetId: "icons",
      keymapId: "keys",
    },
  ],
  tokenSets: [{ id: "base", values: { accent: "accent" }, aliases: {} }],
  keymaps: [{ id: "keys", bindings: [{ keys: ["ctrl+k"], command: "open", when: null }] }],
  recipes: [{ id: "surface", base: { background: "surface" }, variants: [] }],
  iconSets: [{ id: "icons", icons: [{ id: "bullet", unicode: "*", ascii: "*" }] }],
  sceneTemplates: [
    {
      id: "shell",
      root: {
        id: "root",
        kind: "view",
        text: null,
        label: "Shell",
        value: null,
        recipeId: "surface",
        children: [],
      },
    },
  ],
};
const declarativeManifest: DeclarativeManifest = {
  manifestRevision: "0.1",
  packageId: "product.recipes",
  artifactVersion: "1.0.0",
  artifactDigest: computeDeclarativePackageDigest(declarativeResources),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "product.theme",
  displayName: "Product recipes",
  extensionClass: "declarative",
  capabilityRequests: [],
  resourceProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "SyTUI", source: "https://example.test/sytui" },
  provenanceDigest: null,
};
const loadedDeclarative = loadDeclarativePackage(
  { manifest: declarativeManifest, resources: declarativeResources, source: { kind: "bundled" } },
  {
    platform: "universal",
    profile: "product:0.1",
    expectedSource: { kind: "bundled" },
    extensionApiVersion: "0.4",
    supportedContractRange: SYTUI_CORE_REVISION,
  },
);
const slotScope = parseAppLocalComponentSlotScope({
  slots: [{ componentId: "product", slotId: "status", defaultValue: "ready" }],
  overrides: [{ componentId: "product", slotId: "status", value: "done" }],
});

const componentManifest: ComponentManifest = {
  manifestRevision: "0.1",
  packageId: "product.component",
  artifactVersion: "1.0.0",
  artifactDigest: "a".repeat(64),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "product.component",
  installationId: "product.install",
  instanceId: "product.instance",
  displayName: "Product component",
  extensionClass: "component",
  imports: [],
  capabilityRequests: [],
  resourceProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "SyTUI", source: "https://example.test/sytui" },
  provenanceDigest: null,
};
const hostPolicy: ComponentHostPolicy = {
  importAllowlist: [],
  supportedCapabilities: [],
  applicationCapabilities: [],
  userCapabilities: [],
  resourceLimits: resourceProfile,
};
const hostAdmission = admitComponentHost(componentManifest, hostPolicy);
const budget = runnerBudget(resourceProfile);

mediaLease?.release();
mediaHandoff.dispose();
deniedMediaHandoff.dispose();
authAdapter.dispose();
settingsSource.dispose();
externalEditorAdapter.dispose();
testingRenderer.dispose();
nativeHarness.dispose();

void [
  catalogueIsIntact,
  catalogueRecipes,
  extensionRecipes,
  renderedProduct,
  accessibilityView,
  accessibilityShortcut,
  loadedDeclarative,
  slotScope,
  hostAdmission,
  budget,
  authReceipt,
  settingsField,
  settingsSubmit,
  externalEditorReceipt,
  renderDiagnostic,
  serializedRenderDiagnostic,
  nativeCapture,
  NATIVE_TEST_CAPTURE_SCHEMA,
  deniedMediaLease,
  redactedJson,
  redactedText,
  chartTheme,
  launchWeeklyBuilds,
  withUIThemeGlyphs(theme),
  actions,
];
