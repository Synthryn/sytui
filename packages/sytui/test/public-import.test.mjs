import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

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
const inputAttachmentDeclaration = readFileSync(
  join(import.meta.dirname, "..", "dist", "input-attachment.d.ts"),
  "utf8",
);
const uiDeclaration = readFileSync(join(import.meta.dirname, "..", "dist", "ui.d.ts"), "utf8");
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

test("private-subpath rejection does not accept a missing exported target", () => {
  assert.equal(
    isPrivateSubpathResolutionError({
      code: "ERR_MODULE_NOT_FOUND",
      message: "Cannot find module '/missing/internal.js'",
    }),
    false,
  );
});

const facade = await import("sytui");
const ui = await import("sytui/ui");

test("compiled facade entrypoint exposes the application lifecycle", () => {
  assert.deepEqual(Object.keys(facade).toSorted(), [
    "Autocomplete",
    "BarTrack",
    "Breadcrumb",
    "Breadcrumbs",
    "Button",
    "ButtonContext",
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
    "Cell",
    "Chart",
    "Checkbox",
    "CheckboxContext",
    "CheckboxGroup",
    "CheckboxGroupContext",
    "CheckboxGroupStateContext",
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
    "ColorWheel",
    "ColorWheelContext",
    "ColorWheelStateContext",
    "ColorWheelTrack",
    "Column",
    "ComboBox",
    "ComboBoxContext",
    "ComboBoxStateContext",
    "DEFAULT_COMPONENT_THEME",
    "DEFAULT_FOOTER_HEIGHT",
    "DEFAULT_RESOURCE_PROFILE",
    "DEFAULT_SLOT",
    "DEFAULT_STYLE_CONTRAST_RATIO",
    "DEMO_REGION",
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
    "DialogTrigger",
    "Disclosure",
    "DisclosureGroup",
    "DisclosureGroupStateContext",
    "DisclosurePanel",
    "DisclosurePanelContext",
    "DropIndicator",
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
    "I18nProvider",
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
    "MAX_CANVAS_ALT_LENGTH",
    "MAX_CANVAS_CELLS",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH",
    "MAX_LOCAL_FAILURE_DIAGNOSTIC_TEXT_BYTES",
    "MAX_TERMINAL_SURFACE_COLUMNS",
    "MAX_TERMINAL_SURFACE_ROWS",
    "Menu",
    "MenuContext",
    "MenuItem",
    "MenuSection",
    "MenuTrigger",
    "Meter",
    "Modal",
    "ModalContext",
    "ModalOverlay",
    "NumberField",
    "NumberFieldContext",
    "OverlayArrow",
    "OverlayTriggerStateContext",
    "Popover",
    "PopoverContext",
    "ProgressBar",
    "Provider",
    "REPEAT_DELAY_MS",
    "REPEAT_INTERVAL_MS",
    "Radio",
    "RadioContext",
    "RadioGroup",
    "RadioGroupContext",
    "RadioGroupStateContext",
    "RangeCalendar",
    "RangeCalendarContext",
    "RangeCalendarStateContext",
    "RootMenuTriggerStateContext",
    "Row",
    "SEPARATOR_CLASS_NAMES",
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
    "Slider",
    "SliderContext",
    "SliderOutput",
    "SliderThumb",
    "SliderTrack",
    "SubmenuTrigger",
    "Switch",
    "SwitchContext",
    "SytuiAppError",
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
    "VirtualRows",
    "Virtualizer",
    "VirtualizerContext",
    "asCollectionItem",
    "assessStyleContrast",
    "attachInput",
    "cellHeight",
    "chain",
    "compileKeymap",
    "componentThemeCss",
    "createElement",
    "createInputAttachment",
    "createInputRef",
    "createSlotContext",
    "createSourceScheduler",
    "createSourceTransactionScheduler",
    "createSytuiExternalEditorAdapter",
    "createSytuiFailureDiagnostic",
    "createSytuiRenderRoot",
    "createThemeCompiler",
    "cx",
    "dataAttrs",
    "defineConfig",
    "defineKeymap",
    "defineTheme",
    "formatCanonicalKeySequence",
    "formatCommandConflict",
    "formatKeySequence",
    "formatKeySignature",
    "formatSytuiError",
    "getResolvedConfig",
    "glyph",
    "isSytuiError",
    "isSytuiFailureDiagnostic",
    "mergeProps",
    "mergeRefs",
    "parseKeySequence",
    "projectSytuiCellFrame",
    "projectSytuiCellFrameWindow",
    "provide",
    "run",
    "runSytuiTransaction",
    "styleContrastRatio",
    "toIntrinsicProps",
    "token",
    "useContextProps",
    "useDragAndDrop",
    "useEvent",
    "useField",
    "useFieldSlot",
    "useFilter",
    "useFocusManager",
    "useFocusManagerRef",
    "useFocusRing",
    "useFocusable",
    "useHover",
    "useKeyboard",
    "useLabel",
    "useLocale",
    "usePress",
    "useRenderProps",
    "useSlottedContext",
    "useStepperRepeat",
    "useThemeScope",
    "useVirtualCollection",
  ]);
  for (const name of [
    "createElement",
    "createSytuiRenderRoot",
    "projectSytuiCellFrame",
    "projectSytuiCellFrameWindow",
    "run",
  ]) {
    assert.equal(typeof facade[name], "function", `missing compiled sytui export: ${name}`);
  }
  assert.equal(typeof facade.projectSytuiCellFrame, "function");
  assert.equal(typeof facade.DEFAULT_RESOURCE_PROFILE, "object");
  assert.equal(facade.DEFAULT_FOOTER_HEIGHT, 12);
  assert.equal(facade.cx("col", false, ["gap-1", null, "bg-surface"]), "col gap-1 bg-surface");
});

const REMOVED_SOURCE_FACADE_EXPORTS = Object.freeze([
  "createApp",
  "createThemeProvider",
  "createAppSource",
  "createSytuiApp",
  "runApp",
  "runSytuiApp",
  "staticSource",
]);
const REMOVED_SOURCE_FACADE_TYPES = Object.freeze([
  "SytuiAppSource",
  "SytuiAppSourceOptions",
  "SytuiSourceRender",
  "SytuiStaticSource",
]);

test("compiled facade does not expose the removed source application entry points", () => {
  for (const name of REMOVED_SOURCE_FACADE_EXPORTS) {
    assert.equal(name in facade, false, `removed sytui export is still public: ${name}`);
  }
  for (const name of REMOVED_SOURCE_FACADE_TYPES) {
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
    assert.doesNotMatch(facadeTypesDeclaration, new RegExp(`\\b${name}\\b`, "u"));
  }
  assert.equal(typeof facade.run, "function");
  for (const name of ["createReactApp", "runReactApp"]) {
    assert.equal(name in facade, false, `removed sytui export is still public: ${name}`);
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

test("compiled facade attaches a controlled input without a scene ID", () => {
  const controller = {
    snapshot: { focused: false },
    dispatch() {
      return { ok: true, value: null };
    },
    subscribe() {
      return () => undefined;
    },
  };
  const ref = facade.createInputRef(controller);
  const element = ui.Input({ label: "query" });
  const attached = facade.attachInput(ref, element);

  assert.equal(attached.kind, "input");
  assert.equal(typeof attached.props.id, "bigint");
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
  assert.equal(
    provider.compile({ recipe: "app-card", utilities: "card", state: { focus: true } }).ok,
    true,
  );
  const panel = ui.Panel({ style: { recipe: "app-card" }, children: "content" });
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
  assert.doesNotMatch(publicTypesDeclaration, /from ["']@sytui\/(?:core|jsx|ui|spec)["']/u);
  assert.doesNotMatch(declaration, /from ["']@sytui\/(?:core|jsx|ui|spec)["']/u);
  assert.doesNotMatch(styleTypesDeclaration, /from ["']@sytui\/jsx["']/u);
  assert.doesNotMatch(inputAttachmentDeclaration, /from ["']@sytui\/jsx["']/u);
});

test("compiled facade subpaths expose the supported authoring surfaces", () => {
  assert.equal(typeof ui.Text, "function");
});

test("compiled facade entrypoint keeps implementation modules private", () => {
  const removedRendererName = ["render", "Element"].join("");
  for (const name of [
    "createFacadeInteractionHost",
    "createInputInteractionArtifactSnapshot",
    "createNodeTerminalApp",
    removedRendererName,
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
  assert.match(publicTypesDeclaration, /interface SytuiCellFrameProjectionOptions/u);
  assert.match(publicTypesDeclaration, /interface SytuiCellFrameWindowInput/u);
  assert.match(publicTypesDeclaration, /interface SytuiCellFrameWindow/u);
  assert.match(declaration, /projectSytuiCellFrame/u);
  assert.match(declaration, /projectSytuiCellFrameWindow/u);
  assert.doesNotMatch(declaration, /interface SytuiAppOptions[\s\S]*readonly environment\?/u);
  assert.match(uiDeclaration, /from ["']@sytui\/ui["']/u);
  assert.doesNotMatch(uiDeclaration, /@sytui\/host-node/u);
  // `jsxImportSource: "sytui"` resolves the React automatic runtimes.
  const reactRuntime = await import("react/jsx-runtime");
  const reactDevRuntime = await import("react/jsx-dev-runtime");
  const jsxRuntime = await import("sytui/jsx-runtime");
  const jsxDevRuntime = await import("sytui/jsx-dev-runtime");
  assert.equal(jsxRuntime.jsx, reactRuntime.jsx);
  assert.equal(jsxRuntime.jsxs, reactRuntime.jsxs);
  assert.equal(jsxRuntime.Fragment, reactRuntime.Fragment);
  assert.equal(jsxDevRuntime.jsxDEV, reactDevRuntime.jsxDEV);
  await assert.rejects(import("sytui/legacy-native/jsx-runtime"), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
});

test("compiled ui subpath exposes the canonical application authoring surface", () => {
  const requiredExports = [
    "AppShell",
    "Button",
    "CommandPalette",
    "DataGrid",
    "Dialog",
    "Editor",
    "Input",
    "List",
    "Markdown",
    "Panel",
    "Text",
    "Tree",
    "VirtualizedList",
    "ControllerSet",
    "ListController",
    "SelectionController",
    "TabsController",
    "TextInputController",
    "createActionBinding",
    "createActionRegistry",
    "createControllerSetActionHandler",
    "dispatchControllerAction",
    "withUIThemeGlyphs",
    "cx",
  ];
  for (const name of requiredExports) {
    assert.equal(typeof ui[name], "function", `missing canonical sytui/ui export: ${name}`);
  }
});

test("compiled testing subpath exposes render", async () => {
  const testing = await import("sytui/testing");
  assert.equal(typeof testing.render, "function");
});

test("compiled facade rejects guessed controller, action, theme, and test subpaths", async () => {
  const forbiddenSubpaths = [
    "sytui/controllers",
    "sytui/actions",
    "sytui/themes",
    "sytui/core",
    "sytui/host-node",
    "sytui/src/index.js",
    "sytui/dist/index.js",
    "sytui/ui/src/index.js",
  ];
  for (const specifier of forbiddenSubpaths) {
    await assert.rejects(
      import(specifier),
      isPrivateSubpathResolutionError,
      `private subpath unexpectedly resolved: ${specifier}`,
    );
  }
});
