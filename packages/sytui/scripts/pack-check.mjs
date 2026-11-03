#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  closeSync,
  constants,
  fstatSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackedExportTargets,
  assertPackedEntryMetadata,
  assertNativePackageProvenance,
  publicExportSubpaths,
} from "./pack-smoke-support.mjs";
import { assertPackedNativeProvenance } from "./pack-native-extraction.mjs";
import {
  archiveTextContents,
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../scripts/packaged-closure.mjs";
import { assertPackedRemoval } from "../../../scripts/check-removal.mjs";
import {
  addPackedExternalPackage,
  assertInstalledRuntimeGraph,
  launchLocalRegistry,
  startLocalRegistry,
  tarballDigests,
} from "./pack-registry.mjs";
import {
  assertPackedExtensionHostEntrypoints,
  PACKED_EXTENSION_HOST_CONTRACT,
  PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
} from "./pack-extension-host-check.mjs";
import {
  packOfflineExternalPackages,
  printReactArtifacts,
  printReactPeers,
  runAppFrameOcclusionPtyConsumer,
  runReactTsxConsumer,
  writeConsumerPackageManifest,
} from "./pack-consumer-support.mjs";
import { writeConsumerJsxVerification } from "./pack-jsx-check.mjs";
import { PACKED_TAKEOVER_CONTRACT } from "../test/packed-takeover-contract.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGES_ROOT, "..");
const EXTENSION_HOST_RUNTIME_CLEANUP_SCRIPT = resolve(
  PACKAGES_ROOT,
  "sytui-extension-host/test/private-runtime-test-cleanup.py",
);
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const LEGAL_ASSETS = Object.freeze([
  Object.freeze({
    path: "LICENSE",
    canonicalPath: join(REPOSITORY_ROOT, "LICENSE"),
  }),
  Object.freeze({
    path: "THIRD-PARTY-NOTICES",
    canonicalPath: join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"),
  }),
]);
const PACKAGE_NOTICE_ASSET = Object.freeze({
  path: "THIRD-PARTY-NOTICES",
  canonicalPath: join(PACKAGE_ROOT, "THIRD-PARTY-NOTICES"),
});
const DOCUMENTATION_ASSETS = Object.freeze([
  "docs/api.md",
  "docs/migration-guide.md",
  "docs/quickstart.md",
  "STABILITY.md",
]);
const REACT_TYPE_PACKAGE_NAME = "@types/react";
const REACT_TYPE_PACKAGE_VERSION = "19.3.0";

function readManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) {
    throw new Error(`missing package manifest: ${relative(REPOSITORY_ROOT, path)}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid package manifest: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
  if (typeof manifest.name !== "string") {
    throw new Error(`package manifest has no name: ${relative(REPOSITORY_ROOT, path)}`);
  }
  return Object.freeze({ directory, manifest });
}

function packageEntries() {
  return new Map(
    readdirSync(PACKAGES_ROOT, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          /^sytui(?:-|$)/u.test(entry.name) &&
          existsSync(join(PACKAGES_ROOT, entry.name, "package.json")),
      )
      .map((entry) => {
        const packageEntry = readManifest(join(PACKAGES_ROOT, entry.name));
        return [packageEntry.manifest.name, packageEntry];
      }),
  );
}

function packageClosure(target, entries) {
  const order = [];
  const visited = new Set();
  const visiting = new Set();

  function visit(name) {
    if (visited.has(name)) return;
    const entry = entries.get(name);
    if (entry === undefined) {
      throw new Error(`${target.manifest.name} has no local package: ${name}`);
    }
    if (visiting.has(name)) throw new Error(`cyclic local package dependency at ${name}`);
    visiting.add(name);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (entries.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  visit(target.manifest.name);
  return order;
}

export function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    windowsHide: true,
    shell: false,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    const termination =
      result.signal === null ? `code ${String(result.status)}` : `signal ${result.signal}`;
    throw new Error(`${options.label} failed with ${termination}${output ? `\n${output}` : ""}`, {
      cause: { pid: result.pid, status: result.status, signal: result.signal },
    });
  }
  return result.stdout;
}

function packedMetadata(tarball, name, environment) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/package.json"], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `reading packed metadata for ${name}`,
  });
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`packed ${name} metadata is not valid JSON`, { cause: error });
  }
}

function packedNativeAvailableFiles(tarball, environment) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/dist/native/manifest.json"], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: "reading packed native manifest",
  });
  let manifest;
  try {
    manifest = JSON.parse(output);
  } catch (error) {
    throw new Error("packed native manifest is not valid JSON", { cause: error });
  }
  if (typeof manifest !== "object" || manifest === null || !Array.isArray(manifest.artifacts)) {
    throw new Error("packed native manifest has no artifact records");
  }
  const required = [];
  for (const record of manifest.artifacts) {
    if (
      typeof record !== "object" ||
      record === null ||
      typeof record.available !== "boolean" ||
      typeof record.artifact !== "string" ||
      typeof record.attestation !== "string"
    ) {
      throw new Error("packed native manifest has a malformed artifact record");
    }
    if (record.available) {
      required.push(
        `package/${record.artifact}`,
        `package/${record.attestation}`,
        `package/${record.artifact}.sha256`,
      );
    }
  }
  return required;
}

function packedTextContents(name, tarball, files, environment) {
  const snapshot = archiveTextContents(readFileSync(tarball), files);
  if (snapshot !== undefined)
    return new Map([...snapshot].map(([path, bytes]) => [path, bytes.toString("utf8")]));
  const contents = new Map();
  for (const path of files) {
    if (!/\.(?:[cm]?(?:js|ts|jsx|tsx)|d\.[cm]?ts|css|json|map|md|mdx|toml|ya?ml)$/u.test(path))
      continue;
    contents.set(
      path,
      runCommand(TAR_COMMAND, ["-xOf", tarball, path], {
        cwd: REPOSITORY_ROOT,
        env: environment,
        label: `reading packed ${name} removal inventory`,
      }),
    );
  }
  return contents;
}

export function assertLegalAssets(entry) {
  const declaredFiles = entry.manifest.files;
  if (!Array.isArray(declaredFiles)) {
    throw new Error(`${entry.manifest.name} must declare a files allowlist`);
  }
  for (const asset of LEGAL_ASSETS) {
    if (!declaredFiles.includes(asset.path)) {
      throw new Error(`${entry.manifest.name} files allowlist omits ${asset.path}`);
    }
    const packagePath = join(entry.directory, asset.path);
    if (!existsSync(packagePath)) {
      throw new Error(`${entry.manifest.name} is missing ${asset.path}`);
    }
    const packageBytes = readFileSync(packagePath);
    const canonicalBytes = readFileSync(canonicalAssetPath(entry.manifest.name, asset));
    if (!packageBytes.equals(canonicalBytes)) {
      throw new Error(`${entry.manifest.name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function canonicalAssetPath(name, asset) {
  return asset.path === PACKAGE_NOTICE_ASSET.path && name !== "@sytui/host-node"
    ? PACKAGE_NOTICE_ASSET.canonicalPath
    : asset.canonicalPath;
}

export function assertPackedLegalAssets(name, tarball, environment) {
  for (const asset of LEGAL_ASSETS) {
    const packed = runCommand(TAR_COMMAND, ["-xOf", tarball, `package/${asset.path}`], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      label: `reading packed ${asset.path} for ${name}`,
    });
    const canonical = readFileSync(canonicalAssetPath(name, asset), "utf8");
    if (packed !== canonical) {
      throw new Error(`packed ${name} ${asset.path} differs from canonical attribution`);
    }
  }
}

export function assertPackedArchive(
  name,
  sourceManifest,
  tarball,
  environment,
  { requireAggregate = false } = {},
) {
  const archive = runCommand(TAR_COMMAND, ["-tf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `listing packed ${name}`,
  });
  const files = new Set(archive.split(/\r?\n/u).filter(Boolean));
  assertPackedRemoval(name, files, packedTextContents(name, tarball, files, environment));
  if (name === "@sytui/extension-host") {
    assertPackedExtensionHostEntrypoints(
      tarball,
      files,
      environment,
      runCommand,
      TAR_COMMAND,
      REPOSITORY_ROOT,
    );
  }
  const nativeFiles =
    name === "@sytui/host-node" ? packedNativeAvailableFiles(tarball, environment) : [];
  for (const required of [
    "package/package.json",
    "package/README.md",
    "package/dist/index.js",
    "package/dist/index.d.ts",
    ...LEGAL_ASSETS.map((asset) => `package/${asset.path}`),
    ...(name === "@sytui/host-node"
      ? ["package/native-artifacts.json", "package/native-provenance-schema.json"]
      : []),
    ...nativeFiles,
  ]) {
    if (!files.has(required)) throw new Error(`packed ${name} is missing ${required}`);
  }
  if (DOCUMENTATION_ASSETS.some((documentation) => sourceManifest.files.includes(documentation))) {
    for (const documentation of DOCUMENTATION_ASSETS) {
      if (!files.has(`package/${documentation}`)) {
        throw new Error(`packed ${name} is missing documentation ${documentation}`);
      }
    }
  }
  if ([...files].some((file) => /(?:^|\/)src(?:\/|$)/u.test(file))) {
    throw new Error(`packed ${name} includes source files`);
  }
  if (
    name === "@sytui/host-node" &&
    [...files].some((file) => /(?:^|\/)native-test(?:-helper)?(?:[./]|$)/u.test(file))
  ) {
    throw new Error(`packed ${name} includes the private native test helper`);
  }
  const manifest = packedMetadata(tarball, name, environment);
  assertPackedEntryMetadata(name, sourceManifest, manifest);
  assertPackedExportTargets(name, manifest, files);
  assertPackedLegalAssets(name, tarball, environment);
  if (name === "@sytui/host-node") {
    assertPackedNativeProvenance(tarball, environment, { requireAggregate });
  }
}

function packPackage(
  entry,
  destination,
  environment,
  validateLegalAssets = true,
  { requireAggregate = false, npm } = {},
) {
  if (validateLegalAssets) assertLegalAssets(entry);
  if (entry.manifest.name === "@sytui/host-node") {
    assertNativePackageProvenance(entry.directory, { requireAggregate });
  }
  let records;
  try {
    records = JSON.parse(
      runCommand(
        npm.command,
        [
          ...npm.args,
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--json",
          "--loglevel=error",
        ],
        { cwd: entry.directory, env: environment, label: `packing ${entry.manifest.name}` },
      ),
    );
  } catch (error) {
    throw new Error(`packing ${entry.manifest.name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`packing ${entry.manifest.name} returned no tarball`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) {
    throw new Error(`packing ${entry.manifest.name} did not create ${filename}`);
  }
  const digest = tarballDigests(tarball);
  const record = records[0];
  if (record?.shasum !== digest.sha1 || record?.integrity !== digest.integrity) {
    throw new Error(
      `packing ${entry.manifest.name} returned digests that do not match its tarball bytes`,
    );
  }
  if (validateLegalAssets) {
    assertPackedArchive(entry.manifest.name, entry.manifest, tarball, environment, {
      requireAggregate,
    });
  }
  return tarball;
}

function publicImportEntries(name, manifest) {
  return publicExportSubpaths(manifest.exports).map((subpath) => ({
    kind: subpath === "./package.json" ? "json" : "module",
    specifier: subpath === "." ? name : `${name}/${subpath.slice(2)}`,
  }));
}

function takeoverContractCheckFor(target) {
  if (target.manifest.name === "sytui") return PACKED_TAKEOVER_CONTRACT;
  if (target.manifest.name === "@sytui/extension-host") {
    return PACKED_EXTENSION_HOST_CONTRACT;
  }
  return "";
}

function mediaGuideTypeExample() {
  const guide = readFileSync(
    join(REPOSITORY_ROOT, "docs/site/guides/opentui-migration.md"),
    "utf8",
  );
  const recipe = guide.match(
    /^### Retained image routing\r?\n[\s\S]*?```ts\r?\n([\s\S]*?)\r?\n```/mu,
  )?.[1];
  if (recipe === undefined) throw new Error("OpenTUI guide has no typed retained Image recipe");
  return recipe;
}

function packedTypeExample(name) {
  if (name === "sytui") {
    const mediaRecipe = mediaGuideTypeExample();
    return `
import {
  createApp,
  createAppSource,
  createControllerSource,
  createThemeProvider,
  defineTheme,
  glyph,
  token,
  type SytuiActionHandlers,
  type UIActionContext,
} from "sytui";
import { createActionBinding, ListController, Text } from "sytui/ui";
import { generateSytuiStarter } from "sytui/starter";

const theme = defineTheme({
  id: "packed-example",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: glyph("◆", "+") },
});
const provider = createThemeProvider(theme);
const accent = provider.token("accent");
const marker = provider.glyph("marker");
const semanticAccent = token("accent");
const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const source = createControllerSource({
  source: createAppSource({
    initialState: 0,
    render: (count) => Text({ text: String(count) + " " + accent + " " + marker + " " + semanticAccent }),
  }),
  controllers: { list },
});
const binding = createActionBinding({ commandId: "list.activate", title: "activate list item" });
const actions: SytuiActionHandlers = {
  "list.activate": (context: UIActionContext): void => {
    void context;
  },
};
const app = createApp({ source, actions, theme });
const starter = generateSytuiStarter;
void app;
void binding;
void starter;
${mediaRecipe}
`;
  }
  if (name === "@sytui/controllers") {
    return `
import {
  ControllerSet,
  ListController,
  TextInputController,
} from "@sytui/controllers";

const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const set = new ControllerSet({ list });
const input = new TextInputController({ maxLength: 64 });
void set;
void input;
`;
  }
  if (name === "@sytui/testing") {
    return `
import { captureFrameText, testRender } from ${JSON.stringify("@sytui/testing")};
import { Text } from "@sytui/jsx";

const renderer = testRender(Text({ text: "ready" }));
const frameText = captureFrameText(renderer.output.frame);
const keyboard = renderer.user.keyboard("Enter");
renderer.dispose();
void frameText;
void keyboard;
`;
  }
  return "";
}

const PRIVATE_SUBPATH_RESOLUTION_CHECK = String.raw`
function isConsumerPrivateSubpathResolutionError(error) {
  if (error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
  if (typeof process.versions.bun !== "string") return false;
  const message = typeof error?.message === "string" ? error.message : String(error);
  return (
    (error?.name === "ResolveMessage" || error?.name === "Error") &&
    /(?:cannot find module|could not resolve|package subpath|not exported)/iu.test(message)
  );
}
`;

function writeConsumerRuntimeVerification(directory, target) {
  const names = JSON.stringify([target.manifest.name]);
  const publicImports = JSON.stringify(publicImportEntries(target.manifest.name, target.manifest));
  const customThemeCheck =
    target.manifest.name === "sytui"
      ? `
const facade = await import(packageNames[0]);
const { jsx, jsxs } = await import([packageNames[0], "jsx-runtime"].join("/"));
const { UI_THEME_PRESETS } = await import([packageNames[0], "ui"].join("/"));
const theme = facade.defineTheme({
  id: "packed-facade-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: facade.glyph("◆", "+") },
});
const provider = facade.createThemeProvider(theme);
assert.equal(Object.isFrozen(theme), true);
assert.equal(provider.token("accent"), "accent");
assert.equal(provider.glyph("marker"), "marker");
const compiled = provider.compile({
  style: { paint: { foreground: provider.token("accent") } },
});
assert.equal(compiled.ok, true);
assert.equal(compiled.value.style.paint.foreground, "cyan");
const resolvedTheme = provider.resolve({ ascii: true });
assert.equal(resolvedTheme.ok, true);
assert.equal(resolvedTheme.value.glyphs.marker.ascii, "+");
const stateRoot = facade.createSytuiRenderRoot();
const stateContext = {
  events: [],
  interaction: { focusedNodeId: null, terminalFocused: true, viewport: { columns: 32, rows: 4 } },
  previousFrame: null,
  reason: "initial",
};
const presetTheme = facade.defineTheme({
  ...UI_THEME_PRESETS.dark,
  id: "packed-preset-theme",
  tokens: { ...UI_THEME_PRESETS.dark.tokens, brand: "magenta" },
});
const presetRoot = facade.createSytuiRenderRoot({ theme: presetTheme });
for (const columns of [20, 120]) {
  const output = presetRoot(jsx("text", { className: "fg-accent", text: "ready" }), {
    ...stateContext,
    interaction: { ...stateContext.interaction, viewport: { columns, rows: 4 } },
  });
  assert.equal(output.nativeOnly, true);
  assert.ok(
    output.scene?.nodes.some(
      (node) => node.kind === "Text" && node.style.paint.foreground === "magenta",
    ),
  );
}
const incompleteTheme = facade.defineTheme({
  id: "packed-incomplete-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: {
    surface: "black",
    text: "white",
    accent: "cyan",
    "custom-role": "untrusted-theme-value",
  },
  glyphs: {},
});
assert.throws(
  () =>
    facade.createSytuiRenderRoot({ theme: incompleteTheme })(
      jsx("text", { text: "theme probe" }),
      stateContext,
    ),
  (error) => {
    assert.equal(error.code, "SYTUI_APP_RENDER_FAILURE");
    assert.equal(
      error.message,
      "theme is missing required semantic tokens: canvas, raised, muted, heading, focus, selection, border, success, warning, danger",
    );
    assert.equal(error.remedy, "start from a built-in UI theme preset and override its token values");
    assert.equal(error.redacted, true);
    assert.equal(JSON.stringify(error).includes("untrusted-theme-value"), false);
    return true;
  },
);
const invalidThemePath = "/private/custom-theme.json";
const invalidTheme = facade.defineTheme({ ...presetTheme, id: invalidThemePath });
assert.throws(
  () =>
    facade.createSytuiRenderRoot({ theme: invalidTheme })(jsx("text", { text: "path probe" }), stateContext),
  (error) => {
    assert.equal(error.code, "SYTUI_APP_RENDER_FAILURE");
    assert.equal(JSON.stringify(error).includes(invalidThemePath), false);
    return true;
  },
);
const initialStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      semantics: { role: "button", state: { selected: true } },
      text: "selected",
    }),
    jsx("text", {
      id: 13n,
      className: "fg-text disabled:fg-muted",
      semantics: { role: "button", state: { disabled: true } },
      text: "disabled",
    }),
  ],
});
const initialStateFrame = stateRoot(initialStateElement, stateContext);
assert.ok(initialStateFrame.nativeRoot !== undefined);
assert.ok(
  initialStateFrame.nativeRoot.children.some(
    (child) => child.props.style?.paint?.foreground === "dark-muted",
  ),
);
initialStateFrame.onCommit?.();
const nextStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      text: "selected",
    }),
    jsx("text", { id: 13n, className: "fg-text disabled:fg-muted", text: "disabled" }),
  ],
});
const nextStateOutput = stateRoot(nextStateElement, {
  ...stateContext,
  interaction: { ...stateContext.interaction, focusedNodeId: 11n },
  events: [
    {
      command: null,
      event: {
        action: "press",
        button: "primary",
        column: 1,
        delta: 0,
        modifiers: [],
        row: 0,
        routeGeneration: "1",
        type: "mouse",
      },
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer",
      targetId: 12n,
      terminalFocused: true,
      viewport: { columns: 32, rows: 4 },
    },
  ],
});
assert.equal(nextStateOutput.nativeOnly, true);
assert.ok(nextStateOutput.nativeRoot !== undefined);
const nextStatePaints = [
  nextStateOutput.nativeRoot.props.style?.paint,
  ...nextStateOutput.nativeRoot.children.map((child) => child.props.style?.paint),
];
assert.ok(nextStatePaints.some((paint) => paint?.foreground === "danger"));
assert.ok(nextStatePaints.some((paint) => paint?.background === "focus"));
assert.ok(nextStatePaints.some((paint) => paint?.foreground === "warning"));
// The last element stopped declaring itself disabled, so its committed disabled style is gone.
assert.ok(!nextStatePaints.some((paint) => paint?.foreground === "dark-muted"));
`
      : "";
  writeFileSync(
    join(directory, "verify.mjs"),
    `import assert from "node:assert/strict";
import { readdirSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageNames = ${names};
const consumerRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));
const nodeModulesRoot = realpathSync(join(consumerRoot, "node_modules"));
const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
const publicImports = ${publicImports};
${target.manifest.name === "@sytui/extension-host" ? PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT : ""}
${PRIVATE_SUBPATH_RESOLUTION_CHECK}
for (const packageName of packageNames) {
  const module = await import(packageName);
  assert.ok(Object.keys(module).length > 0, \`empty public root: \${packageName}\`);
  const resolved = await import.meta.resolve(packageName);
  assert.ok(resolved.startsWith(nodeModulesUrl), \`workspace resolution for \${packageName}: \${resolved}\`);
  const physicalPath = realpathSync(fileURLToPath(resolved));
  assert.ok(
    physicalPath.startsWith(nodeModulesRoot + sep),
    \`workspace resolution for \${packageName}: \${physicalPath}\`,
  );
  for (const privatePath of ["src/index.js", "dist/index.js", "private"]) {
    await assert.rejects(
      import(packageName + "/" + privatePath),
      isConsumerPrivateSubpathResolutionError,
    );
  }
}
for (const { kind, specifier } of publicImports) {
  const resolved = await import.meta.resolve(specifier);
  if (kind === "module") {
    const module = await import(specifier);
    assert.ok(Object.keys(module).length > 0, \`empty public export: \${specifier}\`);
  }
  assert.ok(resolved.includes("/node_modules/"), \`workspace resolution for \${specifier}: \${resolved}\`);
}
${customThemeCheck}
${takeoverContractCheckFor(target)}
process.stdout.write(\`sytui-pack: \${packageNames.length} clean consumer roots verified\\n\`);
    `,
  );
}

function writeConsumerTypeVerification(directory, target) {
  const moduleImports = publicImportEntries(target.manifest.name, target.manifest).filter(
    ({ kind }) => kind === "module",
  );
  const typeImports = moduleImports.map(
    ({ specifier }, index) =>
      `import type * as PublicExport${String(index)} from ${JSON.stringify(specifier)};`,
  );
  const typeSurface = moduleImports.map((_, index) => `typeof PublicExport${String(index)}`);
  const typeExample = packedTypeExample(target.manifest.name);
  const publicTsxFixture =
    target.manifest.name === "sytui"
      ? readFileSync(join(PACKAGE_ROOT, "test/fixtures/public-consumer.tsx"), "utf8")
      : target.manifest.name === "@sytui/react"
        ? readFileSync(join(PACKAGE_ROOT, "test/fixtures/react-consumer.tsx"), "utf8")
        : null;
  writeFileSync(
    join(directory, target.manifest.name === "@sytui/react" ? "surface.ts" : "verify.ts"),
    `${typeImports.join("\n")}\n\ntype PackedPublicSurface = [${typeSurface.join(", ")}];\nexport type { PackedPublicSurface };\n${typeExample}`,
  );
  if (publicTsxFixture !== null) writeFileSync(join(directory, "verify.tsx"), publicTsxFixture);
  writeFileSync(
    join(directory, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          forceConsistentCasingInFileNames: true,
          lib: ["ES2024", "DOM", "DOM.Iterable"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          noImplicitOverride: true,
          noUncheckedIndexedAccess: true,
          strict: true,
          target: "ES2024",
          types: [],
          ...(publicTsxFixture === null
            ? {}
            : {
                jsx: "react-jsx",
                jsxImportSource: target.manifest.name === "@sytui/react" ? "@sytui/react" : "sytui",
              }),
        },
        include:
          target.manifest.name === "@sytui/react"
            ? ["surface.ts", "verify.tsx"]
            : ["verify.ts", ...(publicTsxFixture === null ? [] : ["verify.tsx"])],
      },
      null,
      2,
    )}\n`,
  );
}

export function runConsumerJsxVerification(directory, environment, typescriptCli = TYPESCRIPT_CLI) {
  if (!existsSync(typescriptCli))
    throw new Error("missing TypeScript compiler for sytui JSX consumer");
  for (const jsx of ["react-jsx", "react-jsxdev"]) {
    runCommand(
      process.execPath,
      [typescriptCli, "--project", `tsconfig.${jsx}.json`, "--pretty", "false"],
      {
        cwd: directory,
        env: environment,
        label: `compiling packed sytui ${jsx} consumer`,
      },
    );
  }
  return runCommand(process.execPath, ["verify-jsx.mjs"], {
    cwd: directory,
    env: environment,
    label: "running packed sytui JSX consumers",
  });
}

function writeConsumer(
  directory,
  tarballs,
  target,
  { allPackages = false, devDependencies = {}, extraPackages = [] } = {},
) {
  const directNames = allPackages
    ? [...tarballs.keys()]
    : [...new Set([target.manifest.name, ...extraPackages])];
  writeConsumerPackageManifest(directory, directNames, tarballs, { devDependencies });
  writeConsumerRuntimeVerification(directory, target);
  writeConsumerTypeVerification(directory, target);
  if (target.manifest.name === "sytui") writeConsumerJsxVerification(directory);
}

function copyAppFrameOcclusionPtyTest(consumerDirectory) {
  const files = [
    [
      join(PACKAGE_ROOT, "test/app-frame-occlusion-pty.test.mjs"),
      join(consumerDirectory, "packages/sytui/test/app-frame-occlusion-pty.test.mjs"),
    ],
    [
      join(PACKAGE_ROOT, "test/app-frame-occlusion-pty-child.mjs"),
      join(consumerDirectory, "packages/sytui/test/app-frame-occlusion-pty-child.mjs"),
    ],
    [
      join(PACKAGE_ROOT, "test/fixtures/app-frame-occlusion.ts"),
      join(consumerDirectory, "packages/sytui/test/fixtures/app-frame-occlusion.ts"),
    ],
    [
      join(REPOSITORY_ROOT, "examples/sytui-showcase/test/terminal-model.mjs"),
      join(consumerDirectory, "examples/sytui-showcase/test/terminal-model.mjs"),
    ],
    [
      join(REPOSITORY_ROOT, "examples/sytui-pty-smoke/test/node-pty-test-helper.mjs"),
      join(consumerDirectory, "examples/sytui-pty-smoke/test/node-pty-test-helper.mjs"),
    ],
    [
      join(REPOSITORY_ROOT, "scripts/release-package-contract.mjs"),
      join(consumerDirectory, "scripts/release-package-contract.mjs"),
    ],
  ];
  for (const [source, destination] of files) {
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }
}

function appFrameOcclusionPtyEnvironment(environment) {
  try {
    const nodePtyEntry = createRequire(import.meta.url).resolve("node-pty");
    const nodeModules = dirname(dirname(dirname(nodePtyEntry)));
    return {
      ...environment,
      NODE_PATH: [nodeModules, environment.NODE_PATH].filter(Boolean).join(delimiter),
    };
  } catch {
    return environment;
  }
}

function runTypeConsumer(directory, environment, name) {
  if (!existsSync(TYPESCRIPT_CLI)) throw new Error(`missing TypeScript compiler for ${name}`);
  runCommand(
    process.execPath,
    [TYPESCRIPT_CLI, "--project", "tsconfig.json", "--pretty", "false"],
    { cwd: directory, env: environment, label: `typechecking ${name} consumer` },
  );
}

function resolveTargetDirectory(packageDirectory) {
  const requested = packageDirectory ?? process.env.npm_package_json ?? process.cwd();
  const resolved = resolve(requested);
  return basename(resolved) === "package.json" ? dirname(resolved) : resolved;
}

export function addBunWorkerProvenance(environment, bunVersion = process.versions.bun) {
  if (typeof bunVersion !== "string") return environment;
  const configuredExecutable = environment.npm_node_execpath;
  const executable =
    typeof configuredExecutable === "string" ? realpathSync(configuredExecutable) : undefined;
  if (typeof executable !== "string" || !isAbsolute(executable)) {
    throw new Error("Bun packed checks require the host-provided npm_node_execpath");
  }
  const digest = createHash("sha256").update(readFileSync(executable)).digest("hex");
  return {
    ...environment,
    SYTUI_NODE_WORKER_EXECUTABLE: executable,
    SYTUI_NODE_WORKER_SHA256: digest,
  };
}

export function runPackCheck(
  packageDirectory,
  { requireAggregate = false, offlineInstall = false } = {},
) {
  const targetDirectory = resolveTargetDirectory(packageDirectory);
  const entries = packageEntries();
  const target = [...entries.values()].find(
    (entry) => resolve(entry.directory) === targetDirectory,
  );
  if (target === undefined) throw new Error(`not an R1 SyTUI package: ${targetDirectory}`);
  offlineInstall ||= target.manifest.name === "@sytui/react";
  const packedConsumerTestPackages =
    target.manifest.name === "sytui"
      ? ["@sytui/testing", "@sytui/ui"]
      : target.manifest.name === "@sytui/react"
        ? ["@sytui/testing"]
        : [];
  const buildOrderSet = new Set(packageClosure(target, entries));
  for (const name of packedConsumerTestPackages) {
    const testPackage = entries.get(name);
    if (testPackage === undefined) throw new Error(`missing packed test package: ${name}`);
    for (const dependency of packageClosure(testPackage, entries)) buildOrderSet.add(dependency);
  }
  const buildOrder = [...buildOrderSet];
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-"));
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(cacheDirectory, { recursive: true });
  mkdirSync(packsDirectory, { recursive: true });
  mkdirSync(consumerDirectory, { recursive: true });
  const environment = addBunWorkerProvenance({
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  });
  const npm = resolveNpmInvocation({
    execPath:
      process.platform === "win32" && typeof process.versions.bun === "string"
        ? environment.npm_node_execpath
        : process.execPath,
  });
  const tarballs = new Map();
  const packedManifests = new Map();
  const consumerDevDependencies =
    target.manifest.name === "@sytui/react" || target.manifest.name === "sytui"
      ? { [REACT_TYPE_PACKAGE_NAME]: REACT_TYPE_PACKAGE_VERSION }
      : {};
  const additionalRegistryPackages = Object.keys(consumerDevDependencies);
  const packagedClosureDirectory = process.env.SYTUI_PACKAGED_CLOSURE_DIR;
  const closureTarballs =
    packagedClosureDirectory === undefined
      ? undefined
      : packagedClosureArchives(packagedClosureDirectory, buildOrder);
  let registryServer;
  let extensionHostRuntimeRoot;
  let extensionHostRuntimeRootSetupStarted = false;
  try {
    if (target.manifest.name === "@sytui/extension-host" || target.manifest.name === "sytui") {
      extensionHostRuntimeRootSetupStarted = true;
      extensionHostRuntimeRoot = createExtensionHostRuntimeRoot(temporaryDirectory);
    }
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const tarball =
        closureTarballs?.get(name) ??
        packPackage(entry, packsDirectory, environment, true, { requireAggregate, npm });
      if (closureTarballs !== undefined) {
        assertPackedArchive(entry.manifest.name, entry.manifest, tarball, environment, {
          requireAggregate,
        });
      }
      tarballs.set(name, tarball);
      packedManifests.set(name, packedMetadata(tarball, name, environment));
    }
    const extensionHostRuntimeEnvironment =
      extensionHostRuntimeRoot === undefined
        ? {}
        : {
            NODE_ENV: "test",
            SYTUI_TEST_PRIVATE_RUNTIME_ROOT: extensionHostRuntimeRoot.path,
          };
    let installEnvironment = { ...environment, ...extensionHostRuntimeEnvironment };
    let installArgs = [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--loglevel=error",
    ];
    if (offlineInstall) {
      packOfflineExternalPackages(tarballs, entries, additionalRegistryPackages, (entry) =>
        packPackage(entry, packsDirectory, environment, false, { npm }),
      );
      installArgs = ["install", "--offline", ...installArgs.slice(1)];
      installEnvironment = {
        ...environment,
        ...extensionHostRuntimeEnvironment,
        npm_config_offline: "true",
        npm_config_registry: "http://127.0.0.1:9/",
      };
      writeConsumer(consumerDirectory, tarballs, target, {
        allPackages: true,
        devDependencies: {},
      });
    } else {
      const registry = startLocalRegistry(
        temporaryDirectory,
        tarballs,
        entries,
        additionalRegistryPackages,
      );
      for (const [name, directory] of registry.externalPacks) {
        const externalEntry = readManifest(directory);
        if (
          name === REACT_TYPE_PACKAGE_NAME &&
          externalEntry.manifest.version !== REACT_TYPE_PACKAGE_VERSION
        ) {
          throw new Error(
            `packed React type support must use ${REACT_TYPE_PACKAGE_NAME}@${REACT_TYPE_PACKAGE_VERSION}`,
          );
        }
        const tarball = packPackage(externalEntry, packsDirectory, environment, false, { npm });
        addPackedExternalPackage(registry, name, tarball, externalEntry.manifest);
      }
      registryServer = launchLocalRegistry(registry);
      installEnvironment = {
        ...environment,
        ...extensionHostRuntimeEnvironment,
        npm_config_offline: "false",
        npm_config_registry: registryServer.url,
      };
      installArgs = [...installArgs, `--registry=${registryServer.url}`];
      writeConsumer(consumerDirectory, tarballs, target, {
        devDependencies: consumerDevDependencies,
        extraPackages: packedConsumerTestPackages,
      });
    }
    if (target.manifest.name === "@sytui/react") {
      printReactArtifacts(tarballs, npm, installArgs, environment);
    }
    runCommand(npm.command, [...npm.args, ...installArgs], {
      cwd: consumerDirectory,
      env: installEnvironment,
      label: `installing ${target.manifest.name} consumer`,
    });
    if (target.manifest.name === "@sytui/react") {
      printReactPeers(npm, consumerDirectory, installEnvironment);
    }
    assertInstalledRuntimeGraph(
      consumerDirectory,
      target.manifest.name,
      buildOrder,
      packedManifests,
    );
    const consumerEnvironment = {
      ...installEnvironment,
      // The packed consumer must not inherit the coordinator's terminal hints:
      // COLORTERM adds an unsupported field to the closed platform witness and
      // NO_COLOR changes the style witness used by this explicit TTY fixture.
      COLORTERM: "",
      NO_COLOR: "",
    };
    const output = runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: consumerEnvironment,
      label: `running ${target.manifest.name} consumer`,
    });
    process.stdout.write(output);
    if (target.manifest.name === "sytui") {
      copyAppFrameOcclusionPtyTest(consumerDirectory);
      const ptyOutput = runAppFrameOcclusionPtyConsumer(
        consumerDirectory,
        appFrameOcclusionPtyEnvironment(consumerEnvironment),
      );
      process.stdout.write(ptyOutput);
    }
    runTypeConsumer(consumerDirectory, consumerEnvironment, target.manifest.name);
    if (target.manifest.name === "@sytui/react") {
      runReactTsxConsumer(consumerDirectory, consumerEnvironment, TYPESCRIPT_CLI);
    }
    if (target.manifest.name === "sytui") {
      runConsumerJsxVerification(consumerDirectory, consumerEnvironment);
    }
  } finally {
    registryServer?.stop();
    if (extensionHostRuntimeRoot !== undefined) {
      removeExtensionHostRuntimeRoot(extensionHostRuntimeRoot);
      rmSync(temporaryDirectory, { recursive: true, force: true });
    } else if (!extensionHostRuntimeRootSetupStarted) {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

function createExtensionHostRuntimeRoot(temporaryDirectory) {
  if (typeof constants.O_DIRECTORY !== "number" || typeof constants.O_NOFOLLOW !== "number") {
    throw new Error("packed extension-host runtime fixture requires directory-safe descriptors");
  }
  const parentPath = realpathSync(temporaryDirectory);
  const path = mkdtempSync(join(parentPath, "sytui-extension-host-runtime-"));
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let parentDescriptor;
  let rootDescriptor;
  try {
    parentDescriptor = openSync(parentPath, flags);
    rootDescriptor = openSync(path, flags);
    const parent = fstatSync(parentDescriptor);
    const root = fstatSync(rootDescriptor);
    const entry = lstatSync(path);
    if (
      !parent.isDirectory() ||
      (process.getuid !== undefined && parent.uid !== process.getuid()) ||
      (parent.mode & 0o7777) !== 0o700 ||
      !root.isDirectory() ||
      entry.isSymbolicLink() ||
      (process.getuid !== undefined && root.uid !== process.getuid()) ||
      (root.mode & 0o7777) !== 0o700 ||
      root.dev !== entry.dev ||
      root.ino !== entry.ino
    ) {
      throw new Error("packed extension-host runtime fixture identity changed during setup");
    }
    return {
      path,
      name: basename(path),
      parentPath,
      parentDevice: parent.dev,
      parentInode: parent.ino,
      device: root.dev,
      inode: root.ino,
      parentDescriptor,
      rootDescriptor,
    };
  } catch (cause) {
    if (rootDescriptor !== undefined) closeSync(rootDescriptor);
    if (parentDescriptor !== undefined) closeSync(parentDescriptor);
    throw cause;
  }
}

function removeExtensionHostRuntimeRoot(root) {
  try {
    const parent = fstatSync(root.parentDescriptor);
    const parentEntry = lstatSync(root.parentPath);
    if (
      parent.dev !== root.parentDevice ||
      parent.ino !== root.parentInode ||
      parentEntry.isSymbolicLink() ||
      parentEntry.dev !== root.parentDevice ||
      parentEntry.ino !== root.parentInode
    ) {
      throw new Error("packed extension-host runtime fixture parent identity changed");
    }
    const result = spawnSync(
      "python3",
      [EXTENSION_HOST_RUNTIME_CLEANUP_SCRIPT, root.name, String(root.device), String(root.inode)],
      {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        stdio: ["ignore", "ignore", "pipe", root.parentDescriptor, root.rootDescriptor],
      },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `packed extension-host runtime fixture cleanup failed: ${result.stderr.trim() || String(result.status)}`,
      );
    }
    const finalParent = fstatSync(root.parentDescriptor);
    const finalParentEntry = lstatSync(root.parentPath);
    if (
      finalParent.dev !== root.parentDevice ||
      finalParent.ino !== root.parentInode ||
      finalParentEntry.isSymbolicLink() ||
      finalParentEntry.dev !== root.parentDevice ||
      finalParentEntry.ino !== root.parentInode
    ) {
      throw new Error(
        "packed extension-host runtime fixture parent identity changed during cleanup",
      );
    }
    if (existsSync(root.path)) {
      throw new Error("packed extension-host runtime fixture left residue");
    }
  } finally {
    closeSync(root.rootDescriptor);
    closeSync(root.parentDescriptor);
  }
}

export function runAggregateCandidateCheck() {
  return runPackCheck(join(REPOSITORY_ROOT, "packages/sytui"), {
    requireAggregate: true,
    offlineInstall: true,
  });
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.includes("--aggregate-candidate")) {
      runAggregateCandidateCheck();
    } else {
      runPackCheck(process.argv[2]);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
