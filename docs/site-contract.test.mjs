import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname);
const SITE = resolve(ROOT, "site");
const ZENSICAL = resolve(ROOT, "../zensical.toml");
const PUBLISHED_HOME = resolve(ROOT, "../site/index.html");
const CATALOGUE_SPEC = resolve(ROOT, "../spec/sytui/component-catalogue.json");
const CORE_THEME_SOURCE = resolve(ROOT, "../packages/sytui-core/src/style-theme.ts");
const UI_THEME_FACADE_SOURCE = resolve(ROOT, "../packages/sytui-ui/src/theme.ts");
const UI_THEME_PRESETS_SOURCE = resolve(ROOT, "../packages/sytui-ui/src/theme-resolution.ts");
const HOST_FACADE_SOURCE = resolve(ROOT, "../packages/sytui-host-node/src/facade.ts");
const REQUIRED = [
  "getting-started/index.md",
  "getting-started/first-app.md",
  "getting-started/stateful-dashboard.md",
  "getting-started/input-and-lifecycle.md",
  "getting-started/styling.md",
  "getting-started/testing.md",
  "guides/common-workflows.md",
  "guides/showcase.md",
  "guides/responsive-layout.md",
  "guides/forms-editor.md",
  "guides/navigation-overlays.md",
  "guides/tables-virtualization.md",
  "guides/themes-utilities.md",
  "guides/testing.md",
  "concepts/index.md",
  "concepts/terminal-model.md",
  "concepts/lifecycle.md",
  "support/index.md",
  "support/troubleshooting.md",
];

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(path) : entry.name.endsWith(".md") ? [path] : [];
  });
}

function isWithin(root, path) {
  const relativePath = relative(root, path);
  return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${sep}`));
}

void test("ships onboarding, primary recipes, concepts, and support pages", () => {
  for (const relativePath of REQUIRED) {
    assert.equal(existsSync(resolve(SITE, relativePath)), true, relativePath);
  }
});

void test("navigates the OpenTUI migration guide and keeps React status explicit", () => {
  const source = readFileSync(ZENSICAL, "utf8");
  const guide = readFileSync(resolve(SITE, "guides/opentui-migration.md"), "utf8");
  const index = readFileSync(resolve(SITE, "guides/index.md"), "utf8");
  assert.match(source, /guides\/opentui-migration\.md/u);
  assert.match(index, /\[Core and React migration matrix\]\(opentui-migration\.md\)/u);
  for (const section of [
    "Migration matrix",
    "Common component starting points",
    "Unsupported and deferred mappings",
    "One behavior, before and after",
  ]) {
    assert.match(guide, new RegExp(`## ${section.replaceAll(" ", "\\s+")}`, "u"));
  }
  assert.match(guide, /`@sytui\/react` is a private `0\.0\.0` authoring\s+experiment/u);
  assert.match(guide, /do not publish\s+or recommend the private adapter/u);
});

void test("maps current OpenTUI media and notification features without parity claims", () => {
  const guide = readFileSync(resolve(SITE, "guides/opentui-migration.md"), "utf8");
  assert.match(guide, /`ImageRenderable`/u);
  assert.match(guide, /React\/Solid `<image>`/u);
  assert.match(guide, /host-provided `MediaCapabilities` and a matching active `MediaLease`/u);
  assert.match(guide, /sanitized `alt` text/u);
  assert.match(guide, /`EmbeddedTerminalRenderable`/u);
  assert.match(guide, /deferred under `SYTUI-1535`/u);
  assert.match(guide, /SyTUI has no public embedded-terminal equivalent/u);
  assert.match(guide, /`renderer\.triggerNotification\(message, title\?\)`/u);
  assert.match(guide, /has no terminal desktop-notification API/u);
  assert.match(guide, /`Toast`[\s\S]*?`ToastStack`[\s\S]*?not desktop notifications/u);
});

void test("keeps site-relative Markdown links resolvable", () => {
  const markdownLink = /\[[^\]]+\]\(([^)]+)\)/gu;
  const broken = markdownFiles(SITE).flatMap((documentPath) => {
    const source = readFileSync(documentPath, "utf8");
    return [...source.matchAll(markdownLink)].flatMap((match) => {
      const target = match[1]?.trim();
      if (target === undefined || target.length === 0) return [];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target)) return [];
      const localTarget = target.split(/[?#]/u, 1)[0];
      if (localTarget.length === 0) return [];
      const targetPath = resolve(dirname(documentPath), localTarget);
      return isWithin(SITE, targetPath) && existsSync(targetPath)
        ? []
        : [`${documentPath} -> ${target}`];
    });
  });
  assert.deepEqual(broken, []);
});

void test("keeps onboarding, primary recipes, concepts, and support in navigation", () => {
  const source = readFileSync(ZENSICAL, "utf8");
  for (const relativePath of REQUIRED) {
    assert.match(source, new RegExp(`(?:["'])${relativePath.replaceAll("/", "\\/")}(?:["'])`, "u"));
  }
});

void test("links the canonical support matrix from one status page", () => {
  const source = readFileSync(resolve(SITE, "support/index.md"), "utf8");
  const target = "../reference/stability.md";
  assert.equal(source.split(target).length - 1, 1);
  assert.match(source, /private incubation alpha/u);
  assert.match(source, /0\.0\.0` and `private: true/u);
});

void test("documents actionable style diagnostics without silent ignores", () => {
  const source = readFileSync(resolve(SITE, "support/troubleshooting.md"), "utf8");
  for (const code of [
    "SYTUI_STYLE_UNKNOWN_UTILITY",
    "SYTUI_STYLE_INVALID_VARIANT",
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    "SYTUI_STYLE_UNSUPPORTED_CAPABILITY",
    "SYTUI_STYLE_INVALID_VALUE",
    "SYTUI_STYLE_INVALID_VARIABLE",
    "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
    "SYTUI_STYLE_LIMIT_EXCEEDED",
    "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
  ]) {
    assert.match(source, new RegExp("`" + code + "`", "u"));
  }
  assert.match(source, /unknown\s+utility, invalid CSS, unsupported variant/u);
  assert.match(source, /never silently ignored/u);
  assert.match(source, /generated compatibility\s+reference/u);
  assert.match(source, /tailwind-compatibility\.md#utility-namespace-index/u);
  assert.match(source, /tailwind-compatibility\.md#variant-index/u);
  assert.match(source, /tailwind-compatibility\.md#css-property-index/u);
  assert.match(source, /tailwind-css-migration\.md#diagnostics-stop-guessing/u);
  assert.match(source, /keep the documented fallback or diagnostic visible/u);
});

void test("documents explicit NO_COLOR and terminal color negotiation", () => {
  const source = readFileSync(resolve(SITE, "concepts/terminal-model.md"), "utf8");
  const lifecycle = readFileSync(resolve(SITE, "concepts/lifecycle.md"), "utf8");
  assert.match(source, /Missing `NO_COLOR`/u);
  assert.match(source, /empty `NO_COLOR` value is also treated as unset/u);
  assert.match(source, /Any non-empty value, including `0` or `false`/u);
  assert.match(source, /`COLORTERM` and `TERM`\s+negotiate color depth/u);
  assert.match(source, /`COLORTERM=truecolor` or `24bit`/u);
  assert.match(source, /a `TERM` containing `truecolor` or `24bit`/u);
  assert.match(source, /`TERM` containing `256color` selects `ansi256`/u);
  assert.match(source, /Non-TTY output and `TERM=dumb` fail closed/u);
  assert.match(source, /`app\.styleEnvironment`/u);
  assert.match(source, /cannot\s+upgrade a no-color environment/u);
  assert.match(source, /Conflicting style-environment overrides are rejected/u);
  assert.match(source, /\.\.\/guides\/themes-utilities\.md/u);
  assert.match(lifecycle, /`app\.styleEnvironment` is the host-resolved/u);
  assert.match(lifecycle, /terminal-model\.md#style-environment-and-no-color-negotiation/u);
});

void test("keeps the first styling sample runnable and advanced guidance linked", () => {
  const source = readFileSync(resolve(SITE, "getting-started/styling.md"), "utf8");
  const responsive = readFileSync(resolve(SITE, "guides/keyboard-pointer-responsive.md"), "utf8");
  assert.match(source, /replace `src\/main\.tsx` with this sample and run `npm start`/u);
  assert.match(source, /import \{ runApp, staticSource \} from "sytui"/u);
  assert.match(source, /await runApp\(\{/u);
  assert.match(source, /`className` accepts SyTUI's bounded terminal utility vocabulary/u);
  assert.match(source, /\.\.\/reference\/tailwind-compatibility\.md/u);
  assert.match(
    source,
    /\.\.\/concepts\/terminal-model\.md#style-environment-and-no-color-negotiation/u,
  );
  assert.match(source, /\.\.\/guides\/themes-utilities\.md/u);
  assert.match(source, /\.\.\/guides\/showcase\.md/u);
  assert.doesNotMatch(
    source,
    /matching route witness|color evidence `Unknown`|`NO_COLOR` is absolute/u,
  );
  assert.match(responsive, /20, 40, and 80 columns/u);
  assert.match(responsive, /UI_THEME_PRESETS/u);
  assert.match(responsive, /const preset = UI_THEME_PRESETS\.dark;/u);
  assert.match(
    responsive,
    /const theme = defineTheme\(\{\s*\.\.\.preset,\s*id: "build-console",\s*tokens: \{\s*\.\.\.preset\.tokens,[\s\S]*?brand: "#22d3ee"/u,
  );
  assert.match(responsive, /mouse:hover:inverse/u);
  assert.match(responsive, /focus:underline/u);
  assert.match(responsive, /disabled:dim\s+disabled:fg-muted/u);
});

void test("identifies getting started as a checkout workflow", () => {
  const source = readFileSync(resolve(SITE, "getting-started/index.md"), "utf8");
  assert.match(source, /for a source checkout, not an npm registry install/u);
  assert.match(source, /SyTUI packages are private and are not published to npm/u);
  assert.match(source, /local packages built from a checkout/u);
});

void test("documents showcase prerequisites, run command, and visual target", () => {
  const source = readFileSync(resolve(SITE, "guides/showcase.md"), "utf8");
  assert.match(source, /source checkout,\s+not as\s+an installable npm package/u);
  assert.match(
    source,
    /Node\.js `>=22.22.1 <23`, npm, and the repository's pinned Rust toolchain/u,
  );
  assert.match(
    source,
    /npm ci[\s\S]*npm run build[\s\S]*npm --prefix examples\/sytui-showcase run run/u,
  );
  assert.match(source, /`120x32`[\s\S]*`80x24`[\s\S]*`40x16`[\s\S]*`20x16`/u);
  assert.match(source, /terminal-cell output; they do not claim pixel output/u);
});

void test("documents web-to-terminal and relationship authoring boundaries", () => {
  const firstApp = readFileSync(resolve(SITE, "getting-started/first-app.md"), "utf8");
  const migration = readFileSync(resolve(SITE, "guides/tailwind-css-migration.md"), "utf8");
  assert.match(firstApp, /terminal-cell application, not a browser or drop-in DOM renderer/u);
  assert.match(firstApp, /native\s+Rust runtime owns[\s\S]*layout in terminal cells/u);
  assert.match(firstApp, /`app\.styleEnvironment` reports/u);
  assert.match(firstApp, /Cell\s+output is the portable baseline/u);
  assert.match(firstApp, /semantic command IDs rather than browser event\s+handlers/u);
  assert.match(firstApp, /Keyboard and pointer\s+routes can then reach the same handler/u);
  assert.match(firstApp, /`@sytui\/react` is a private `0\.0\.0` authoring adapter/u);
  assert.match(firstApp, /does not provide a DOM, browser event model/u);
  assert.match(migration, /not a drop-in browser renderer/u);
  assert.match(
    migration,
    /Ordinary `sytui\/ui` JSX lowers each element independently and does not infer/u,
  );
  assert.match(migration, /`group-\*` and `peer-\*` variants/u);
  assert.match(migration, /explicit `group` or `peer` evidence/u);
  assert.match(migration, /class\s+utilities are compiled first and `style\.utilities` second/u);
  assert.match(migration, /utility, matched stylesheet, typed style, and inline CSS order/u);
  assert.match(migration, /private `@sytui\/react` `0\.0\.0`\s+adapter/u);
});

void test("documents semantic truecolor tokens and negotiated Tailwind overrides", () => {
  const source = readFileSync(resolve(SITE, "guides/themes-utilities.md"), "utf8");
  assert.match(source, /truecolor `#RRGGBB` value/u);
  assert.match(source, /surface: "#101827"/u);
  assert.match(source, /`truecolor`[\s\S]*`ansi256`[\s\S]*`ansi16`[\s\S]*`monochrome`/u);
  assert.match(source, /nearest xterm-256 palette entry/u);
  assert.match(source, /nearest ANSI16 color name/u);
  assert.match(source, /terminal default color/u);
  assert.match(source, /`truecolor → ansi256 → ansi16 → monochrome`/u);
  assert.match(source, /`styleEnvironment\.colorDepth`/u);
  assert.match(source, /`NO_COLOR` is absolute/u);
  assert.match(source, /any non-empty value—including `0` and `false`/u);
  assert.match(source, /--color-console-accent: #22d3ee/u);
  assert.match(source, /--color-console-accent: #fbbf24/u);
  assert.match(source, /const accent = tailwind\.value\.resolve\("color", "console-accent"\)/u);
  assert.match(source, /compileTailwindUtilities\("text-console-accent"/u);
  assert.match(source, /second `@theme` declaration wins by source order/u);
});

void test("documents selectable built-in terminal theme presets", () => {
  const source = readFileSync(resolve(SITE, "guides/themes-utilities.md"), "utf8");
  assert.match(
    source,
    /public app themes keep every\s+required semantic role, including `focus` and `selection`/u,
  );
  assert.match(source, /UI presets alias `accent` to `brand`/u);
  assert.match(source, /import \{ Panel, Text, UI_THEME_PRESETS \} from "sytui\/ui"/u);
  assert.match(source, /const preset = UI_THEME_PRESETS\.dark;/u);
  assert.match(source, /brand: "#22d3ee"/u);
  assert.match(source, /four terminal-native presets/u);
  assert.match(source, /`dark`, `light`,\s+`high-contrast`, and `distinctive`/u);
  assert.match(source, /import \{ UI_THEME_PRESET_NAMES, UI_THEME_PRESETS \} from "sytui\/ui"/u);
  assert.match(source, /UI_THEME_PRESETS\[selectedName\]/u);
  assert.match(source, /\.\.\.preset,/u);
  assert.match(source, /tokens:\s*\{\s*\.\.\.preset\.tokens,/u);
  assert.match(source, /brand: "truecolor:ff4f8b"/u);
  assert.match(source, /not\s+DOM themes/u);
  assert.match(source, /host still negotiates color depth and no-color behavior/u);
});

void test("keeps theme authoring tied to the token and host evidence contracts", () => {
  const source = readFileSync(resolve(SITE, "guides/themes-utilities.md"), "utf8");
  const core = readFileSync(CORE_THEME_SOURCE, "utf8");
  const uiFacade = readFileSync(UI_THEME_FACADE_SOURCE, "utf8");
  const ui = readFileSync(UI_THEME_PRESETS_SOURCE, "utf8");
  const host = readFileSync(HOST_FACADE_SOURCE, "utf8");
  const defaultTheme = core.slice(
    core.indexOf("export const DEFAULT_THEME"),
    core.indexOf("const DEFAULT_THEME_PROFILE_ID"),
  );
  for (const token of [
    "default",
    "canvas",
    "surface",
    "raised",
    "text",
    "muted",
    "heading",
    "accent",
    "focus",
    "selection",
    "border",
    "success",
    "warning",
    "danger",
  ]) {
    assert.match(defaultTheme, new RegExp(`\\b${token}:`, "u"));
    assert.match(source, new RegExp(`\\x60${token}\\x60`, "u"));
  }

  const presetBlock = ui.match(
    /export const UI_THEME_PRESETS:[\s\S]*?= deepFreeze\(\{([\s\S]*?)\n\}\);/u,
  );
  assert.ok(presetBlock, "canonical UI theme presets are missing");
  const presets = presetBlock[1];
  const presetNames = [
    ...presets.matchAll(/^[ \t]{2}(?:"([^"]+)"|([a-z][\w-]*)):\s*createUIThemePreset\(/gmu),
  ].map((match) => match[1] ?? match[2]);
  assert.equal(presetNames.length, 4);
  assert.equal(presets.match(/\bbrand:\s+"truecolor:[0-9a-f]{6}"/gu)?.length, 4);

  const namesBlock = ui.match(
    /export const UI_THEME_PRESET_NAMES:[\s\S]*?Object\.freeze\(\[([\s\S]*?)\]\)/u,
  );
  assert.ok(namesBlock, "canonical UI theme preset names are missing");
  const exportedPresetNames = [...namesBlock[1].matchAll(/^[ \t]*"([^"]+)"/gmu)].map(
    (match) => match[1],
  );
  assert.deepEqual(exportedPresetNames, presetNames);

  const documentedPresetNames = source.match(
    /four terminal-native presets:\s*`([^`]+)`,\s*`([^`]+)`,\s*`([^`]+)`, and\s*`([^`]+)`/u,
  );
  assert.deepEqual(documentedPresetNames?.slice(1), presetNames);

  const presetReexport = uiFacade.match(
    /export\s*\{([^}]+)\}\s*from\s*["']\.\/theme-resolution\.ts["']/u,
  );
  assert.ok(presetReexport, "theme facade does not re-export the split preset source");
  for (const name of ["UI_THEME_PRESETS", "UI_THEME_PRESET_NAMES"]) {
    assert.match(presetReexport[1], new RegExp(`\\b${name}\\b`, "u"));
  }

  const colorResolver = host.slice(
    host.indexOf("function resolveColorEnvironment"),
    host.indexOf("function minColorDepth"),
  );
  assert.match(colorResolver, /nativeObservation[\s\S]*observedColorDepth/u);
  assert.match(colorResolver, /capabilityRouteMatches/u);
  assert.match(
    source,
    /non-headless native observation[\s\S]*authoritative before the first frame/u,
  );
  assert.match(source, /explicit `styleEnvironment` request can only narrow/u);
  assert.match(source, /route-scoped color[\s\S]*route matches the selected route/u);
  assert.match(source, /Headless\s+observation[\s\S]*does not prove color/u);
  assert.match(source, /`NO_COLOR` is absolute/u);
  assert.doesNotMatch(source, /`TERM` containing `truecolor`[^\n]*selects/u);
  assert.doesNotMatch(source, /`COLORTERM=truecolor`[^\n]*overrides/u);
});

void test("keeps the public visual recipe runnable and token-safe", () => {
  const source = readFileSync(resolve(SITE, "guides/themes-utilities.md"), "utf8");
  const start = source.indexOf("## Render a 120x20 visual recipe");
  const end = source.indexOf("## Map a Tailwind variable into a semantic token", start);
  assert.ok(start >= 0 && end > start, "visual recipe section is missing");
  const recipe = source.slice(start, end);
  assert.match(recipe, /import \{ renderComponent \} from "@sytui\/testing"/u);
  assert.match(recipe, /import \{ Panel, Stack, Text, UI_THEME_PRESETS \} from "sytui\/ui"/u);
  assert.match(recipe, /for \(const columns of \[120, 20\]\)/u);
  assert.match(recipe, /assert\.equal\(renderer\.output\.frame\.rows, 20\)/u);
  assert.match(recipe, /renderer\.screen\.getByRole\("region", \{ name: role \}\)/u);
  assert.match(recipe, /renderer\.dispose\(\)/u);
  for (const utility of [
    "bg-canvas",
    "bg-surface",
    "border-border",
    "bg-raised",
    "border-accent",
    "fg-brand",
    "border-danger",
    "fg-danger",
  ]) {
    assert.match(recipe, new RegExp(`\\b${utility}\\b`, "u"));
  }
  assert.doesNotMatch(recipe, /(?:packages\/|src\/|@sytui\/core)/u);
});

void test("publishes the configured stylesheet and navigation order", () => {
  const source = readFileSync(PUBLISHED_HOME, "utf8");
  assert.match(source, /<link rel="stylesheet" href="\.\/assets\/stylesheets\/extra\.css">/u);

  const tabs = source.match(/<nav class="md-tabs"[\s\S]*?<\/nav>/u)?.[0];
  assert.ok(tabs, "published home page is missing configured tabs");
  const labels = [...tabs.matchAll(/<a\b[^>]*class="md-tabs__link"[^>]*>([\s\S]*?)<\/a>/gu)].map(
    (match) =>
      (match[1] ?? "")
        .replace(/<[^>]+>/gu, " ")
        .replace(/\s+/gu, " ")
        .trim(),
  );
  assert.deepEqual(labels, [
    "Home",
    "Getting started",
    "Concepts",
    "Guides",
    "Reference",
    "Support",
  ]);
});

void test("keeps the local catalogue identity aligned with the canonical spec", () => {
  const source = readFileSync(resolve(SITE, "reference/ui.md"), "utf8");
  const manifest = JSON.parse(readFileSync(CATALOGUE_SPEC, "utf8"));
  assert.equal(source.includes(`revision \`${manifest.revision}\``), true);
  assert.equal(source.includes(`\`${manifest.hash}\``), true);
  assert.equal(source.includes(`\`${manifest.digestScope}\``), true);
  assert.equal(source.includes("`" + manifest.contractId + "`"), true);
  assert.equal(source.includes("`" + manifest.hashAlgorithm + "`"), true);
  assert.match(source, /descriptions and\s+examples as well as the contract fields/u);
  assert.match(
    source,
    /Executable `component` and `render`\s+functions are deliberately excluded/u,
  );
  assert.match(source, /value\?: unknown\): boolean/u);
  assert.match(source, /malformed values return `false`/u);
});

void test("keeps the catalogue inventory aligned with the canonical spec", () => {
  const source = readFileSync(resolve(SITE, "reference/ui.md"), "utf8");
  const manifest = JSON.parse(readFileSync(CATALOGUE_SPEC, "utf8"));
  const inventoryStart = source.indexOf("## Complete inventory\n");
  const inventoryEnd = source.indexOf(
    "## Focused recipes and ownership boundaries\n",
    inventoryStart,
  );
  assert.notEqual(inventoryStart, -1);
  assert.notEqual(inventoryEnd, -1);

  const codeValues = /`([^`]+)`/gu;
  const values = (cell) => [...cell.matchAll(codeValues)].map((match) => match[1]);
  const inventory = new Map();
  for (const row of source.slice(inventoryStart, inventoryEnd).split("\n")) {
    const cells = row
      .split("|")
      .slice(1, -1)
      .map((value) => value.trim());
    if (cells.length !== 4 || !cells[0]?.startsWith("`")) continue;
    const [name, ...aliases] = values(cells[0]);
    assert.ok(name);
    assert.equal(inventory.has(name), false, "duplicate catalogue inventory entry: " + name);
    inventory.set(name, {
      aliases,
      props: values(cells[1]),
      states: values(cells[2]),
      parts: values(cells[3]),
    });
  }

  assert.equal(inventory.size, manifest.components.length);
  for (const component of manifest.components) {
    assert.deepEqual(
      inventory.get(component.name),
      {
        aliases: component.aliases,
        props: component.props,
        states: component.states,
        parts: component.parts,
      },
      component.name,
    );
  }
});

void test("documents independent dialog dismissal composition", () => {
  const source = readFileSync(resolve(SITE, "guides/navigation-overlays.md"), "utf8");
  assert.match(source, /`Dialog` has the safe UI default: `dismissible` is `false`/u);
  assert.match(
    source,
    /`DialogController` has an independent default: `dismissible` is `true`[\s\S]*`closeOnEscape` and `closeOnOutsideClick`/u,
  );
  assert.match(
    source,
    /`DialogController`[\s\S]*does not create rendered\s+keyboard or pointer routes/u,
  );
  assert.match(
    source,
    /`dismissible: true`, or when `closeOnEscape` and `closeOnOutsideClick` are set/u,
  );
  assert.match(source, /`Sheet` and `ConfirmDialog` default `dismissible` to `true`/u);
  assert.match(source, /import \{ DialogController \} from "@sytui\/controllers"/u);
  assert.match(source, /import \{ ConfirmDialog, Dialog, Sheet, Text \} from "sytui\/ui"/u);
  assert.match(
    source,
    /dismissible: true[\s\S]*closeOnEscape: true[\s\S]*closeOnOutsideClick: false/u,
  );
});
