import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { View } from "../src/jsx/index.ts";

const declaration = readFileSync(join(import.meta.dirname, "..", "dist", "index.d.ts"), "utf8");
const adaptersDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "adapters.d.ts"),
  "utf8",
);
const facadeTypesDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "facade-types.d.ts"),
  "utf8",
);
const publicTypesDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "public-types.d.ts"),
  "utf8",
);
const styleTypesDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "style-types.d.ts"),
  "utf8",
);
const inputBindingDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "input-binding.d.ts"),
  "utf8",
);
const errorDiagnosticsDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "error-diagnostics.d.ts"),
  "utf8",
);

function isPrivateSubpathResolutionError(error) {
  return error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
}

const facade = await import("@synthryn/sytui");

test("compiled facade entrypoint exposes the application lifecycle", () => {
  assert.deepEqual(Object.keys(facade).toSorted(), [
    "Autocomplete",
    "Badge",
    "BarTrack",
    "Breadcrumb",
    "Breadcrumbs",
    "Button",
    "ButtonContext",
    "CODE_BLOCK_CLASSES",
    "CODE_BLOCK_DEFAULTS",
    "CODE_LANGUAGES",
    "COMMAND_PALETTE_CLASSES",
    "COMMAND_PALETTE_DEFAULTS",
    "COMPONENT_TOKENS",
    "Calendar",
    "CalendarCell",
    "CalendarContext",
    "CalendarGrid",
    "CalendarGridBody",
    "CalendarGridHeader",
    "CalendarHeaderCell",
    "CalendarStateContext",
    "Canvas",
    "Card",
    "CardContent",
    "CardDescription",
    "CardFooter",
    "CardHeader",
    "CardTitle",
    "Cell",
    "Chart",
    "Checkbox",
    "CheckboxContext",
    "CheckboxGroup",
    "CheckboxGroupContext",
    "CheckboxGroupStateContext",
    "Chip",
    "CodeBlock",
    "CodeBlockContext",
    "Collection",
    "ColorArea",
    "ColorAreaContext",
    "ColorAreaStateContext",
    "ColorField",
    "ColorFieldContext",
    "ColorPicker",
    "ColorPickerStateContext",
    "ColorSlider",
    "ColorSliderContext",
    "ColorSliderStateContext",
    "ColorSwatch",
    "ColorSwatchContext",
    "ColorSwatchPicker",
    "ColorSwatchPickerContext",
    "ColorSwatchPickerItem",
    "ColorThumb",
    "Column",
    "ColumnResizer",
    "ComboBox",
    "ComboBoxContext",
    "ComboBoxStateContext",
    "CommandPalette",
    "ContextMenuTrigger",
    "ControlSizeContext",
    "DEFAULT_COMPONENT_THEME",
    "DEFAULT_FOOTER_HEIGHT",
    "DEFAULT_RESOURCE_PROFILE",
    "DEFAULT_SLOT",
    "DEFAULT_STYLE_CONTRAST_RATIO",
    "DIFF_VIEW_CLASSES",
    "DIFF_VIEW_DEFAULTS",
    "DateField",
    "DateFieldContext",
    "DateFieldStateContext",
    "DateInput",
    "DateInputContext",
    "DatePicker",
    "DatePickerContext",
    "DatePickerStateContext",
    "DateRangePicker",
    "DateRangePickerContext",
    "DateRangePickerStateContext",
    "DateSegment",
    "Dialog",
    "DialogContext",
    "DialogDescription",
    "DialogFooter",
    "DialogHeader",
    "DialogTrigger",
    "DiffView",
    "DiffViewContext",
    "Disclosure",
    "DisclosureGroup",
    "DisclosureGroupStateContext",
    "DisclosurePanel",
    "DisclosurePanelContext",
    "DropIndicator",
    "EmptyState",
    "EmptyStateAction",
    "EmptyStateDescription",
    "EmptyStateIcon",
    "EmptyStateTitle",
    "ErrorBoundary",
    "FIELD_ERROR_CLASS_NAME",
    "FieldContext",
    "FieldError",
    "FieldErrorContext",
    "FocusScope",
    "Form",
    "FormContext",
    "FormStateContext",
    "GROUP_CLASS_NAME",
    "GridList",
    "GridListItem",
    "Group",
    "GroupContext",
    "HEADING_CLASS_NAME",
    "Header",
    "HeaderContext",
    "Heading",
    "HeadingContext",
    "HoverCard",
    "HoverCardTrigger",
    "I18nProvider",
    "ICON_NAMES",
    "Icon",
    "Image",
    "Input",
    "InputContext",
    "KEYBOARD_CLASS_NAME",
    "Keyboard",
    "KeyboardContext",
    "LABEL_CLASS_NAME",
    "Label",
    "LabelContext",
    "Link",
    "LinkContext",
    "ListBox",
    "ListBoxContext",
    "ListBoxItem",
    "ListBoxSection",
    "ListLayout",
    "ListStateContext",
    "MARKDOWN_CLASSES",
    "MARKDOWN_DEFAULTS",
    "MAX_CANVAS_ALT_LENGTH",
    "MAX_CANVAS_CELLS",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES",
    "MAX_TERMINAL_SURFACE_COLUMNS",
    "MAX_TERMINAL_SURFACE_INPUT_BYTES",
    "MAX_TERMINAL_SURFACE_LINE_LENGTH",
    "MAX_TERMINAL_SURFACE_POINTER_CAPTURES",
    "MAX_TERMINAL_SURFACE_ROWS",
    "MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS",
    "Markdown",
    "MarkdownContext",
    "MarkdownStream",
    "Menu",
    "MenuContext",
    "MenuItem",
    "MenuSection",
    "MenuTrigger",
    "Meter",
    "Modal",
    "ModalContext",
    "ModalOverlay",
    "Notice",
    "NoticeDescription",
    "NoticeTitle",
    "NumberField",
    "NumberFieldContext",
    "OverlayArrow",
    "OverlayTriggerStateContext",
    "Pagination",
    "Popover",
    "PopoverContext",
    "ProgressBar",
    "Provider",
    "Radio",
    "RadioContext",
    "RadioGroup",
    "RadioGroupContext",
    "RadioGroupStateContext",
    "RangeCalendar",
    "RangeCalendarContext",
    "RangeCalendarStateContext",
    "ResizableHandle",
    "ResizablePanel",
    "ResizablePanelGroup",
    "RootMenuTriggerStateContext",
    "Row",
    "SEPARATOR_CLASS_NAMES",
    "ScrollPanel",
    "Scrollback",
    "SearchField",
    "SearchFieldContext",
    "Select",
    "SelectContext",
    "SelectStateContext",
    "SelectValue",
    "SelectValueContext",
    "SelectionIndicator",
    "SelectionIndicatorContext",
    "Separator",
    "SeparatorContext",
    "SharedElement",
    "SharedElementContext",
    "SharedElementTransition",
    "Sheet",
    "Sidebar",
    "SidebarContent",
    "SidebarFooter",
    "SidebarGroup",
    "SidebarGroupLabel",
    "SidebarHeader",
    "SidebarInset",
    "SidebarItem",
    "SidebarProvider",
    "SidebarSeparator",
    "SidebarTrigger",
    "Skeleton",
    "Slider",
    "SliderContext",
    "SliderOutput",
    "SliderThumb",
    "SliderTrack",
    "Spinner",
    "SubmenuTrigger",
    "Switch",
    "SwitchContext",
    "SytuiAppError",
    "TERMINAL_SURFACE_DISCLOSURE",
    "TERMINAL_SURFACE_PROTOCOL",
    "TEXT_CLASS_NAME",
    "Tab",
    "TabList",
    "TabPanel",
    "Table",
    "TableBody",
    "TableContext",
    "TableHeader",
    "TableLayout",
    "Tabs",
    "TabsContext",
    "Tag",
    "TagGroup",
    "TagList",
    "TerminalSurface",
    "TerminalSurfaceController",
    "Text",
    "TextArea",
    "TextAreaContext",
    "TextContext",
    "TextField",
    "TextFieldContext",
    "ThemeProvider",
    "TimeField",
    "TimeFieldContext",
    "TimeFieldStateContext",
    "Toast",
    "ToastContent",
    "ToastContext",
    "ToastQueue",
    "ToastRegion",
    "ToastRegionContext",
    "ToastStateContext",
    "ToggleButton",
    "ToggleButtonContext",
    "ToggleButtonGroup",
    "ToggleButtonGroupContext",
    "ToggleGroupStateContext",
    "TokenField",
    "TokenInput",
    "Toolbar",
    "ToolbarContext",
    "Tooltip",
    "TooltipContext",
    "TooltipTrigger",
    "TooltipTriggerStateContext",
    "Tree",
    "TreeContext",
    "TreeItem",
    "TreeItemContent",
    "VIRTUAL_FEED_DEFAULTS",
    "VirtualFeed",
    "VirtualRows",
    "Virtualizer",
    "VirtualizerContext",
    "accessibility",
    "asCollectionItem",
    "assessStyleContrast",
    "assessThemeContrast",
    "cellHeight",
    "chain",
    "cn",
    "compileKeymap",
    "compileTailwindSnapshot",
    "componentThemeCss",
    "composeRenderProps",
    "createSytuiExternalEditorAdapter",
    "createSytuiFailureDiagnostic",
    "createThemeCompiler",
    "cx",
    "defineConfig",
    "defineKeymap",
    "defineLocale",
    "defineTheme",
    "detectEnvironment",
    "formatCanonicalKeySequence",
    "formatCommandConflict",
    "formatKeySequence",
    "formatKeySignature",
    "formatSytuiError",
    "glyph",
    "isSytuiError",
    "isSytuiFailureDiagnostic",
    "markdownRenderedText",
    "mergeProps",
    "mergeRefs",
    "parseKeySequence",
    "parsePastedPaths",
    "parseTailwindSnapshot",
    "provide",
    "run",
    "runSytuiTransaction",
    "styleContrastRatio",
    "tailwindSnapshotKey",
    "terminalSafe",
    "token",
    "useAction",
    "useApp",
    "useCapabilities",
    "useClipboard",
    "useContextProps",
    "useDragAndDrop",
    "useEnvironment",
    "useEvent",
    "useField",
    "useFieldSlot",
    "useFilter",
    "useFocusManager",
    "useFocusManagerRef",
    "useFocusRequest",
    "useFocusRing",
    "useFocusable",
    "useHover",
    "useKeyboard",
    "useLabel",
    "useLocale",
    "useNotify",
    "usePixelLayout",
    "usePress",
    "useProgramStatusSupport",
    "useRenderContext",
    "useRenderProps",
    "useScrollPanelWidth",
    "useSidebar",
    "useSlottedContext",
    "useTerminalColors",
    "useTerminalProgress",
    "useTerminalTitle",
    "useThemeScope",
    "useVirtualCollection",
    "variants",
  ]);
  assert.equal(typeof facade.run, "function", "missing compiled sytui export: run");
  assert.equal(typeof facade.DEFAULT_RESOURCE_PROFILE, "object");
  assert.equal(facade.DEFAULT_FOOTER_HEIGHT, 12);
  assert.equal(facade.cx("col", false, ["gap-1", null, "bg-surface"]), "col gap-1 bg-surface");
});

const REMOVED_SOURCE_FACADE_EXPORTS = Object.freeze([
  "createSlotContext",
  "dataAttrs",
  "toIntrinsicProps",
  "useStepperRepeat",
  "createApp",
  "createReactApp",
  "runReactApp",
  "createThemeProvider",
  "createAppSource",
  "createSytuiApp",
  "runApp",
  "runSytuiApp",
  "staticSource",
  "attachInput",
  "createElement",
  "createInputAttachment",
  "createInputRef",
  "createSytuiRenderRoot",
  "projectSytuiCellFrame",
  "projectSytuiCellFrameWindow",
  "createSourceScheduler",
  "createSourceTransactionScheduler",
]);
const REMOVED_SOURCE_FACADE_TYPES = Object.freeze([
  "SytuiAppSource",
  "SytuiAppSourceOptions",
  "SytuiSourceRender",
  "SytuiStaticSource",
  "SourceTransaction",
  "SourceTransactionScheduler",
  "SytuiSourceChange",
  "SytuiSourceChangeKind",
  "SytuiSourceCommit",
  "SytuiSourceScheduler",
  "SytuiSourceSchedulerOptions",
  "SytuiSourceTransaction",
  "SytuiMeasuredScroll",
  "SytuiMeasuredScrollLookup",
]);

test("compiled facade does not expose the removed source application entry points", () => {
  for (const name of REMOVED_SOURCE_FACADE_EXPORTS) {
    assert.equal(name in facade, false, `removed sytui export is still public: ${name}`);
  }
  for (const name of REMOVED_SOURCE_FACADE_TYPES) {
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
    assert.doesNotMatch(facadeTypesDeclaration, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("compiled facade exposes bounded local failure diagnostics", () => {
  const failure = new facade.SytuiAppError({
    code: "SYTUI_APP_RENDER_FAILURE",
    message: "SYTUI_THEME_UNRESOLVED",
    remedy: "choose a declared theme token",
  });
  const diagnostic = facade.createSytuiFailureDiagnostic(failure, {
    enabled: true,
    component: "Dashboard",
    ancestry: ["App", "Dashboard"],
  });

  assert.deepEqual(diagnostic, {
    code: "SYTUI_APP_RENDER_FAILURE",
    stage: "render",
    category: "theme",
    component: "Dashboard",
    ancestry: ["App", "Dashboard"],
    remedy: "choose a declared theme token",
  });
  assert.equal(facade.isSytuiFailureDiagnostic(diagnostic), true);
  assert.equal(facade.MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH, 8);
});

test("compiled facade entrypoint accepts a custom theme without internal imports", () => {
  const theme = facade.defineTheme({
    id: "packed-facade-theme",
    mode: "dark",
    colorDepth: "ansi16",
    tokens: { accent: "cyan", surface: "black" },
    tokenAliases: { brand: "accent" },
    utilityAliases: { card: "col p-1 bg-surface border-brand" },
    recipes: {
      "app-card": {
        base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
        variants: [
          {
            name: "focus",
            when: { state: { focus: true } },
            style: { paint: { emphasis: ["bold"] } },
          },
        ],
      },
    },
    glyphs: { marker: facade.glyph("◆", "+") },
  });
  const provider = facade.createThemeCompiler(theme);

  assert.equal(Object.isFrozen(theme), true);
  assert.equal(provider.token("accent"), "accent");
  assert.equal(provider.token("brand"), "brand");
  assert.equal(provider.glyph("marker"), "marker");
  const panel = View({ style: { recipe: "app-card" }, children: "content" });
  assert.equal(panel.props.style.recipe, "app-card");
  assert.deepEqual(provider.resolve({ ascii: true }), {
    ok: true,
    value: {
      id: "packed-facade-theme",
      mode: "dark",
      colorDepth: "ansi16",
      noColor: false,
      ascii: true,
      tokens: { accent: "cyan", surface: "black" },
      tokenAliases: { brand: "accent" },
      utilityAliases: { card: "col p-1 bg-surface border-brand" },
      glyphs: { marker: { unicode: "◆", ascii: "+" } },
      recipes: {
        "app-card": {
          base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
          variants: [
            {
              name: "focus",
              when: { state: { focus: true } },
              style: { paint: { emphasis: ["bold"] } },
            },
          ],
        },
      },
    },
  });
});

test("packed facade declarations keep styling types on the public graph", () => {
  assert.match(publicTypesDeclaration, /SytuiStyleClassName/u);
  assert.match(publicTypesDeclaration, /SytuiClassNameValue/u);
  assert.match(errorDiagnosticsDeclaration, /SytuiFailureDiagnostic/u);
  assert.doesNotMatch(publicTypesDeclaration, /from ["']@sytui\/(?:core|jsx|spec)["']/u);
  assert.doesNotMatch(declaration, /from ["']@sytui\/(?:core|jsx|spec)["']/u);
  assert.doesNotMatch(styleTypesDeclaration, /from ["']@sytui\/jsx["']/u);
});

test("compiled facade entrypoint keeps implementation modules private", () => {
  for (const name of [
    "createFacadeInteractionHost",
    "createInputInteractionArtifactSnapshot",
    "createNodeTerminalApp",
    "renderElement",
    "TerminalAppError",
  ]) {
    assert.equal(name in facade, false, `private implementation leaked from sytui: ${name}`);
  }
});

test("compiled facade declarations keep implementation packages private", () => {
  assert.doesNotMatch(declaration, /from ["']@sytui\/(?:core|host-node|jsx|spec)["']/u);
  assert.doesNotMatch(declaration, /export type \{[^}]+\} from ["']@sytui\//u);
  assert.doesNotMatch(inputBindingDeclaration, /from ["']@sytui\/(?:core|host-node|jsx|spec)["']/u);
  assert.doesNotMatch(inputBindingDeclaration, /export type \{[^}]+\} from ["']@sytui\//u);
});

test("compiled facade declarations expose semantic options and supported subpaths", async () => {
  for (const name of ["SytuiExternalEditorRequest", "SytuiTransactionReceipt"]) {
    assert.match(adaptersDeclaration, new RegExp(`(?:interface|type) ${name}\\b`, "u"));
  }
  assert.match(facadeTypesDeclaration, /readonly advanced\?: SytuiAdvancedAppOptions/u);
  assert.match(facadeTypesDeclaration, /readonly keymap\?:/u);
  assert.match(publicTypesDeclaration, /interface SytuiKeymapInspection/u);
  assert.doesNotMatch(declaration, /interface SytuiAppOptions[\s\S]*readonly environment\?/u);
  // `jsxImportSource: "@synthryn/sytui"` resolves the React automatic runtimes.
  const reactRuntime = await import("react/jsx-runtime");
  const reactDevRuntime = await import("react/jsx-dev-runtime");
  const jsxRuntime = await import("@synthryn/sytui/jsx-runtime");
  const jsxDevRuntime = await import("@synthryn/sytui/jsx-dev-runtime");
  assert.equal(jsxRuntime.jsx, reactRuntime.jsx);
  assert.equal(jsxRuntime.jsxs, reactRuntime.jsxs);
  assert.equal(jsxRuntime.Fragment, reactRuntime.Fragment);
  assert.equal(jsxDevRuntime.jsxDEV, reactDevRuntime.jsxDEV);
  for (const specifier of [
    "@synthryn/sytui/legacy-native",
    "@synthryn/sytui/legacy-native/jsx-runtime",
  ]) {
    await assert.rejects(import(specifier), isPrivateSubpathResolutionError, specifier);
  }
});

test("compiled testing subpath exposes render", async () => {
  const testing = await import("@synthryn/sytui/testing");
  assert.equal(typeof testing.render, "function");
});

test("compiled facade rejects guessed controller, action, theme, and test subpaths", async () => {
  const forbiddenSubpaths = [
    "@synthryn/sytui/controllers",
    "@synthryn/sytui/actions",
    "@synthryn/sytui/themes",
    "@synthryn/sytui/core",
    "@synthryn/sytui/host-node",
    "@synthryn/sytui/src/index.js",
    "@synthryn/sytui/dist/index.js",
    "@synthryn/sytui/ui",
    "@synthryn/sytui/ui/src/index.js",
  ];
  for (const specifier of forbiddenSubpaths) {
    await assert.rejects(
      import(specifier),
      isPrivateSubpathResolutionError,
      `private subpath unexpectedly resolved: ${specifier}`,
    );
  }
});

test("importing the package entry loads no state-library module an app has not rendered", () => {
  const script = `
    import { registerHooks } from "node:module";
    const specifiers = new Set();
    registerHooks({
      resolve(specifier, context, next) {
        specifiers.add(specifier);
        return next(specifier, context);
      },
    });
    await import("@synthryn/sytui");
    console.log(JSON.stringify([...specifiers]));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  // The controlled-state helper backs every text field and the toast queue class is public API;
  // both are a few modules. Every other hook loads when its component first renders.
  const allowed = new Set(["react-stately/useControlledState", "react-stately/useToastState"]);
  const loaded = JSON.parse(output).filter(
    (specifier) =>
      /^(?:react-stately|@internationalized\/)/u.test(specifier) && !allowed.has(specifier),
  );
  assert.deepEqual(loaded, []);
});
