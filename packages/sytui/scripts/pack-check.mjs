#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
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
  NATIVE_DEPENDENT_PACKAGES,
  withNativeOptionalDependencies,
} from "./native-optional-dependencies.mjs";
import {
  archiveTextContents,
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../scripts/release/packaged-closure.mjs";
import { assertPackedRemoval } from "../../../scripts/check/check-removal.mjs";
import {
  addPackedExternalPackage,
  assertInstalledRuntimeGraph,
  launchLocalRegistry,
  startLocalRegistry,
  tarballDigests,
} from "./pack-registry.mjs";
import {
  packOfflineExternalPackages,
  printReactArtifacts,
  printReactPeers,
  runAppFrameOcclusionPtyConsumer,
  runReactTsxConsumer,
  writeConsumerPackageManifest,
} from "./pack-consumer-support.mjs";
import { PACKED_REACT_ROOT_CONTRACT } from "../test/packed-react-root-contract.mjs";
import { PACKED_TAKEOVER_CONTRACT } from "../test/packed-takeover-contract.mjs";

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGES_ROOT, "..");
const NATIVE_PACKAGES_ROOT = resolve(REPOSITORY_ROOT, "native");
const NATIVE_PACKAGE_PATTERN = /^@sytui\/native-/u;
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
  const directories = [
    [PACKAGES_ROOT, /^sytui(?:-|$)/u],
    [NATIVE_PACKAGES_ROOT, /./u],
  ].flatMap(([root, pattern]) =>
    readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          pattern.test(entry.name) &&
          existsSync(join(root, entry.name, "package.json")),
      )
      .map((entry) => join(root, entry.name)),
  );
  const read = directories.map((directory) => readManifest(directory));
  const natives = read.filter(({ manifest }) => NATIVE_PACKAGE_PATTERN.test(manifest.name));
  const nativeNames = natives.map(({ manifest }) => manifest.name);
  const nativeVersion = natives[0]?.manifest.version;
  return new Map(
    read.map(({ directory, manifest }) => [
      manifest.name,
      Object.freeze({
        directory,
        manifest: withNativeOptionalDependencies(manifest, nativeNames, nativeVersion),
      }),
    ]),
  );
}

function hostUsesGlibc() {
  return process.report?.getReport().header.glibcVersionRuntime !== undefined;
}

/** A staged per-platform native package that npm installs on this host (os, cpu and libc match). */
function nativePackageInstallsHere({ directory, manifest }) {
  const libc = hostUsesGlibc() ? "glibc" : "musl";
  return (
    existsSync(join(directory, "dist/native")) &&
    manifest.os?.includes(process.platform) === true &&
    manifest.cpu?.includes(process.arch) === true &&
    (manifest.libc === undefined || (process.platform === "linux" && manifest.libc.includes(libc)))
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
    for (const dependency of Object.keys(entry.manifest.optionalDependencies ?? {})) {
      const optional = entries.get(dependency);
      if (optional !== undefined && nativePackageInstallsHere(optional)) visit(dependency);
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
  return asset.path === PACKAGE_NOTICE_ASSET.path &&
    name !== "@sytui/host-node" &&
    !NATIVE_PACKAGE_PATTERN.test(name)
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

function assertPackedNativePackage(name, files, tarball, environment) {
  const manifest = packedMetadata(tarball, name, environment);
  const cell = name.replace(NATIVE_PACKAGE_PATTERN, "");
  const config = JSON.parse(
    runCommand(TAR_COMMAND, ["-xOf", tarball, "package/native-artifacts.json"], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      label: `reading packed native configuration for ${name}`,
    }),
  );
  const declared = config.cells.find((candidate) => candidate.id === cell);
  if (declared === undefined) throw new Error(`packed ${name} declares no ${cell} cell`);
  if (!Array.isArray(manifest.os) || !Array.isArray(manifest.cpu)) {
    throw new Error(`packed ${name} must declare os and cpu so npm installs it only where it runs`);
  }
  for (const required of [
    "package/README.md",
    ...LEGAL_ASSETS.map((asset) => `package/${asset.path}`),
    "package/dist/native/manifest.json",
    "package/dist/native/checksums.json",
    "package/dist/native/provenance.json",
    `package/${declared.artifact}`,
    `package/${declared.attestation}`,
    `package/${declared.artifact}.sha256`,
  ]) {
    if (!files.has(required)) throw new Error(`packed ${name} is missing ${required}`);
  }
  assertPackedLegalAssets(name, tarball, environment);
  const foreign = [...files].find(
    (file) => file.endsWith(".node") && file !== `package/${declared.artifact}`,
  );
  if (foreign !== undefined)
    throw new Error(`packed ${name} carries another cell's binary ${foreign}`);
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
  if (NATIVE_PACKAGE_PATTERN.test(name)) {
    assertPackedNativePackage(name, files, tarball, environment);
    return;
  }
  assertPackedRemoval(name, files, packedTextContents(name, tarball, files, environment));
  const nativeFiles =
    name === "@sytui/host-node" ? packedNativeAvailableFiles(tarball, environment) : [];
  for (const required of [
    "package/package.json",
    "package/README.md",
    "package/dist/index.bundle.js",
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
  const unbundled = [...files].find(
    (file) =>
      /^package\/dist\/.+\.js$/u.test(file) &&
      !/^package\/dist\/(?:chunk-[^/]+|[^/]+\.(?:bundle|body))\.js$/u.test(file) &&
      !file.startsWith("package/dist/native/"),
  );
  if (unbundled !== undefined)
    throw new Error(`packed ${name} includes unbundled module ${unbundled}`);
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

// `npm pack` reads the on-disk manifest; the native platform pins exist only in the staged copy.
function withStagedManifest(entry, run) {
  if (!NATIVE_DEPENDENT_PACKAGES.includes(entry.manifest.name)) return run();
  const path = join(entry.directory, "package.json");
  const original = readFileSync(path);
  writeFileSync(path, `${JSON.stringify(entry.manifest, null, 2)}\n`);
  try {
    return run();
  } finally {
    writeFileSync(path, original);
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
      withStagedManifest(entry, () =>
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
  if (target.manifest.name === "sytui") {
    return `${PACKED_TAKEOVER_CONTRACT}\n${PACKED_REACT_ROOT_CONTRACT}`;
  }
  return "";
}

function mediaGuideTypeExample() {
  return [
    'import { Image } from "@sytui/react";',
    'import { createMediaSource } from "sytui/ui";',
    "",
    "export function createBuildPreview(pngBase64: string) {",
    '  const source = createMediaSource({ mimeType: "image/png", data: pngBase64 });',
    "  return (",
    "    <Image",
    '      alt="Build preview"',
    "      bounds={{ columns: 14, rows: 5 }}",
    "      columns={20}",
    '      cellFallback="No preview"',
    "      source={source}",
    "    />",
    "  );",
    "}",
  ].join("\n");
}

function packedTypeExample(name) {
  if (name === "sytui") {
    return `
import {
  createThemeCompiler,
  defineTheme,
  glyph,
  run,
  token,
  type SytuiActionHandlers,
  type UIActionContext,
} from "sytui";
import { createActionBinding, ListController } from "sytui/ui";
import { generateSytuiStarter } from "sytui/starter";
import { render } from "sytui/testing";

const theme = defineTheme({
  id: "packed-example",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: {
    accent: "cyan",
    border: "gray",
    canvas: "black",
    danger: "red",
    focus: "cyan",
    heading: "white",
    muted: "gray",
    raised: "black",
    selection: "blue",
    success: "green",
    surface: "black",
    text: "white",
    warning: "yellow",
  },
  glyphs: { marker: glyph("◆", "+") },
});
const provider = createThemeCompiler(theme);
const accent = provider.token("accent");
const marker = provider.glyph("marker");
const semanticAccent = token("accent");
const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const binding = createActionBinding({ commandId: "list.activate", title: "activate list item" });
const actions: SytuiActionHandlers = {
  "list.activate": (context: UIActionContext): void => {
    void context;
  },
};
const start: typeof run = run;
const startOptions = { actions, theme };
const starter = generateSytuiStarter;
const testRenderer: typeof render = render;
void [start, startOptions, binding, list, accent, marker, semanticAccent, starter, testRenderer];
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

// The packed consumer must load the artifact from the installed platform package, not a bundled copy.
function nativePackageCheckSource(nativePackages) {
  return nativePackages.length === 0
    ? ""
    : `
const { nativeArtifactUrl } = await import("@sytui/host-node");
const artifactPath = fileURLToPath(nativeArtifactUrl()).replaceAll("\\\\", "/");
assert.ok(
  ${JSON.stringify(nativePackages)}.some((name) => artifactPath.includes(\`/node_modules/\${name}/\`)),
  \`native artifact must resolve from an installed platform package: \${artifactPath}\`,
);`;
}

function writeConsumerRuntimeVerification(directory, target, nativePackages) {
  const names = JSON.stringify([target.manifest.name]);
  const publicImports = JSON.stringify(publicImportEntries(target.manifest.name, target.manifest));
  const customThemeCheck =
    target.manifest.name === "sytui"
      ? `
const facade = await import(packageNames[0]);
const { UI_THEME_PRESETS } = await import([packageNames[0], "ui"].join("/"));
const { jsx, jsxs } = await import("@sytui/jsx/jsx-runtime");
const theme = facade.defineTheme({
  id: "packed-facade-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: facade.glyph("◆", "+") },
});
const provider = facade.createThemeCompiler(theme);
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
${nativePackageCheckSource(nativePackages)}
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
  if (target.manifest.name === "sytui") {
    writeFileSync(join(directory, "media.tsx"), `${mediaGuideTypeExample()}\n`);
  }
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
                jsxImportSource: target.manifest.name === "sytui" ? "sytui" : "@sytui/react",
              }),
        },
        include:
          target.manifest.name === "@sytui/react"
            ? ["surface.ts", "verify.tsx"]
            : [
                "verify.ts",
                ...(publicTsxFixture === null ? [] : ["verify.tsx"]),
                ...(target.manifest.name === "sytui" ? ["media.tsx"] : []),
              ],
      },
      null,
      2,
    )}\n`,
  );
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
  writeConsumerRuntimeVerification(
    directory,
    target,
    [...tarballs.keys()].filter((name) => NATIVE_PACKAGE_PATTERN.test(name)),
  );
  writeConsumerTypeVerification(directory, target);
}

function copyAppFrameOcclusionPtyTest(consumerDirectory) {
  const files = [
    [PACKAGE_ROOT, "packages/sytui/test/app-frame-occlusion-pty.test.mjs"],
    [PACKAGE_ROOT, "packages/sytui/test/app-frame-occlusion-pty-child.mjs"],
    [PACKAGE_ROOT, "packages/sytui/test/pty-native-source.ts"],
    [PACKAGE_ROOT, "packages/sytui/test/fixtures/app-frame-occlusion.ts"],
    [REPOSITORY_ROOT, "examples/sytui-showcase/test/terminal-model.mjs"],
    [REPOSITORY_ROOT, "examples/sytui-pty-smoke/test/node-pty-test-helper.mjs"],
    [REPOSITORY_ROOT, "examples/sytui-pty-smoke/test/python-owner.mjs"],
    [REPOSITORY_ROOT, "examples/sytui-pty-smoke/test/owned-pty-guardian.py"],
    [REPOSITORY_ROOT, "examples/sytui-pty-smoke/test/drag-pty-smoke.py"],
    [REPOSITORY_ROOT, "scripts/release/release-package-contract.mjs"],
  ];
  for (const [root, relativePath] of files) {
    // Package files live under `packages/sytui` in the consumer layout.
    const source = join(
      root,
      root === PACKAGE_ROOT ? relativePath.slice("packages/sytui/".length) : relativePath,
    );
    const destination = join(consumerDirectory, relativePath);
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
  try {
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
    let installEnvironment = { ...environment };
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
  } finally {
    registryServer?.stop();
    rmSync(temporaryDirectory, { recursive: true, force: true });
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
