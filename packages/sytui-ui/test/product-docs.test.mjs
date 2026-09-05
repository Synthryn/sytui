import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const TYPESCRIPT_PACKAGE = createRequire(import.meta.url).resolve("typescript");
const TYPESCRIPT_CLI = resolve(TYPESCRIPT_PACKAGE, "..", "..", "bin", "tsc");
const PRODUCT_FIXTURE = resolve(import.meta.dirname, "fixtures/product-recipes.ts");
const DOCUMENTS = Object.freeze([
  "README.md",
  "packages/sytui-ui/README.md",
  "packages/sytui-jsx/README.md",
  "packages/sytui-core/README.md",
  "packages/sytui-controllers/README.md",
  "packages/sytui-extension-sdk/README.md",
  "packages/sytui-extension-host/README.md",
  "packages/sytui-testing/README.md",
  "packages/sytui-spec/README.md",
  "packages/sytui/docs/product-guide.md",
]);

function compileFixture(path) {
  return spawnSync(
    process.execPath,
    [
      TYPESCRIPT_CLI,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      path,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );
}

test("compiles the public product recipes with strict TypeScript", () => {
  const result = compileFixture(PRODUCT_FIXTURE);
  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});

test("keeps catalogue, accessibility, and extension recipes on public entrypoints", async () => {
  const [ui, jsx, core, sdk, host, facade, testing] = await Promise.all([
    import("@sytui/ui"),
    import("@sytui/jsx"),
    import("@sytui/core"),
    import("@sytui/extension-sdk"),
    import("@sytui/extension-host"),
    import("sytui"),
    import("@sytui/testing"),
  ]);

  for (const name of ["CATALOGUE", "CATALOGUE_MANIFEST", "verifyCatalogueHash", "AppShell"])
    assert.ok(name in ui, `missing public UI recipe export: ${name}`);
  for (const name of ["jsx", "lowerSemanticTree", "View"])
    assert.equal(typeof jsx[name], "function", `missing public JSX recipe export: ${name}`);
  for (const name of ["createAccessibilitySnapshot", "openAccessibilityView"])
    assert.equal(typeof core[name], "function", `missing public accessibility export: ${name}`);
  for (const name of ["computeDeclarativePackageDigest", "loadDeclarativePackage"])
    assert.equal(typeof sdk[name], "function", `missing public extension SDK export: ${name}`);
  for (const name of ["admitComponentHost", "runnerBudget"])
    assert.equal(typeof host[name], "function", `missing public extension host export: ${name}`);
  for (const name of [
    "createSytuiAuthAdapter",
    "createSytuiExternalEditorAdapter",
    "createSytuiSettingsForm",
    "createSytuiSettingsSource",
  ]) {
    assert.equal(typeof facade[name], "function", `missing public sytui adapter export: ${name}`);
  }
  for (const name of [
    "createNativeTestHarness",
    "createRenderDiagnostic",
    "redactJsonValue",
    "redactText",
    "renderComponent",
    "serializeRenderDiagnostic",
  ]) {
    assert.equal(typeof testing[name], "function", `missing public testing export: ${name}`);
  }
});

test("runs takeover, media, native harness, diagnostics, and redaction recipes", async () => {
  const [facade, testing, ui] = await Promise.all([
    import("sytui"),
    import("@sytui/testing"),
    import("@sytui/ui"),
  ]);

  const auth = facade.createSytuiAuthAdapter({
    onAction: productAuthAction,
  });
  try {
    const authReceipt = requireSuccess(
      await auth.dispatch({ type: "login", requestId: "product-login" }),
    );
    assert.equal(authReceipt.outcome, "completed");
    assert.equal(auth.snapshot.principal?.id, "product-user");
  } finally {
    auth.dispose();
  }

  const settings = facade.createSytuiSettingsSource({
    codec: {
      parse: parseProductSettings,
    },
    initialValues: { compact: false, profile: "default" },
  });
  try {
    const form = facade.createSytuiSettingsForm({
      source: settings,
      fields: [
        {
          key: "profile",
          kind: "text",
          label: "Profile",
          parse: (input) => ({ ok: true, value: input }),
        },
        {
          key: "compact",
          kind: "boolean",
          label: "Compact",
          parse: (input) => ({ ok: true, value: input === "true" }),
        },
      ],
      onSubmit: () => undefined,
    });
    assert.equal(form.setField("profile", "fast").ok, true);
    const submit = requireSuccess(await form.submit());
    assert.equal(submit.outcome, "completed");
    assert.equal(form.snapshot.dirty, false);
  } finally {
    settings.dispose();
  }

  const editor = facade.createSytuiExternalEditorAdapter((request) => ({
    outcome: "completed",
    content: `${request.content}\nupdated`,
  }));
  try {
    const editorReceipt = requireSuccess(
      await editor.handoff({
        requestId: "product-editor",
        filePath: "/tmp/product.md",
        content: "draft",
        mode: "save",
      }),
    );
    assert.equal(editorReceipt.content, "draft\nupdated");
    assert.equal(editorReceipt.outcome, "completed");
  } finally {
    editor.dispose();
  }

  const source = ui.createMediaSource({ mimeType: "image/png", data: "iVBORw0KGgo=" });
  const bounds = { columns: 4, rows: 2 };
  let acquisitions = 0;
  let releases = 0;
  const handoff = ui.createMediaCapabilityHandoff({
    capabilities: { images: true },
    acquire(request) {
      acquisitions += 1;
      assert.equal(request.protocol, ui.MEDIA_SURFACE_PROTOCOL);
      return { id: "product-media/1", release: () => (releases += 1) };
    },
  });
  try {
    const lease = requireNonNull(handoff.acquire(source, bounds, "1"), "media lease was denied");
    const media = ui.Media({
      alt: "preview",
      bounds,
      capabilities: handoff.capabilities,
      generation: "1",
      lease,
      source,
    });
    assert.equal(media.children[0]?.kind, "custom-surface");
    assert.equal(acquisitions, 1);
    lease.release();
    assert.equal(releases, 1);
  } finally {
    handoff.dispose();
  }
  const denied = ui.createMediaCapabilityHandoff({
    capabilities: { images: false },
    acquire: () => {
      throw new Error("disabled media must not acquire");
    },
  });
  assert.equal(denied.acquire(source, bounds, "1"), null);
  denied.dispose();

  const renderer = testing.renderComponent(() => ui.Text({ text: "private product text" }), {
    viewport: { columns: 20, rows: 4 },
  });
  try {
    const diagnostic = testing.createRenderDiagnostic(renderer.output);
    assert.equal(diagnostic.schema, "sytui.render-diagnostic:0.1");
    assert.equal(diagnostic.redacted, true);
    assert.doesNotMatch(JSON.stringify(diagnostic), /private product text/u);
    const serialized = requireSuccess(testing.serializeRenderDiagnostic(renderer.output));
    assert.doesNotMatch(serialized, /private product text/u);
  } finally {
    const disposed = renderer.dispose();
    assert.equal(disposed.ok, true);
  }

  const redacted = testing.redactJsonValue({ class: "semantic", secret: "password=hunter2" });
  assert.equal(redacted.class, "semantic");
  assert.ok(Object.values(redacted).includes("<redacted>"));
  assert.doesNotMatch(JSON.stringify(redacted), /hunter2/u);
  assert.equal(testing.redactText("Bearer product-token"), "<redacted>");

  const harness = testing.createNativeTestHarness({
    initialMicros: "7",
    viewport: { columns: 20, rows: 4 },
  });
  try {
    assert.equal(harness.terminal.text("ready").kind, "text");
    const capture = await harness.capture();
    assert.equal(capture.schema, testing.NATIVE_TEST_CAPTURE_SCHEMA);
    assert.equal(capture.atMicros, "7");
    assert.ok(capture.inputEvents.length > 0);
    assert.match(capture.sha256, /^[a-f0-9]{64}$/u);
  } finally {
    harness.dispose();
  }
});

function frameLines(frame) {
  const lines = Array.from({ length: frame.rows }, () => ({ text: "", column: 0 }));
  const spans = [...frame.spans].toSorted(
    (left, right) =>
      left.row - right.row ||
      left.startColumn - right.startColumn ||
      left.id.localeCompare(right.id),
  );
  for (const span of spans) {
    const line = lines[span.row];
    if (line === undefined) continue;
    line.text += " ".repeat(Math.max(0, span.startColumn - line.column));
    line.text += span.text;
    line.column = Math.max(line.column, span.startColumn + span.width);
  }
  return lines.map(({ text }) => text.trimEnd());
}

function findBrokenLinks() {
  const markdownLink = /\[[^\]]+\]\(([^)]+)\)/gu;
  return DOCUMENTS.flatMap((document) => {
    const documentPath = resolve(REPOSITORY_ROOT, document);
    const source = readFileSync(documentPath, "utf8");
    return [...source.matchAll(markdownLink)].flatMap((match) => {
      const target = match[1]?.trim();
      if (target === undefined || target.length === 0) return [];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target)) return [];
      const localTarget = target.split(/[?#]/u, 1)[0];
      if (localTarget.length === 0) return [];
      const targetPath = resolve(dirname(documentPath), localTarget);
      return existsSync(targetPath)
        ? []
        : [`${relative(REPOSITORY_ROOT, documentPath)} -> ${target}`];
    });
  });
}

function requireSuccess(result) {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireNonNull(value, message) {
  assert.notEqual(value, null, message);
  return value;
}

function productAuthAction(action, snapshot) {
  return action.type === "login"
    ? {
        outcome: "completed",
        snapshot: {
          status: "signed-in",
          principal: { id: "product-user", label: "Product user" },
          revision: snapshot.revision + 1,
          error: null,
        },
      }
    : { outcome: "completed" };
}

function parseProductSettings(value) {
  if (
    value === null ||
    typeof value !== "object" ||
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
}

test("keeps the catalogue chart snapshot useful at the 20-column boundary", async () => {
  const ui = await import("@sytui/ui");
  const testing = await import("@sytui/testing");
  const element = ui.Chart({
    id: "narrow-chart",
    columns: 20,
    label: "Builds",
    points: [
      { id: "compile", label: "compile", value: 3 },
      { id: "tests", label: "tests", value: 2 },
    ],
    valueSuffix: " jobs",
  });
  const renderer = testing.createComponentTestRenderer(element, {
    viewport: { columns: 20, rows: 4 },
  });
  try {
    const rendered = renderer.output;
    assert.deepEqual(
      {
        viewport: { columns: rendered.frame.columns, rows: rendered.frame.rows },
        lines: frameLines(rendered.cellFrame),
        semantic: rendered.accessibility.nodes.map(({ role, name, value }) => ({
          role,
          name,
          value,
        })),
      },
      {
        viewport: { columns: 20, rows: 4 },
        lines: ["compile: 3 jobs", "tests: 2 jobs", "", ""],
        semantic: [
          { role: "chart", name: "Builds", value: "compile: 3 jobs, tests: 2 jobs" },
          { role: "listitem", name: "compile", value: "3 jobs" },
          { role: "listitem", name: "tests", value: "2 jobs" },
        ],
      },
    );
  } finally {
    const disposed = renderer.dispose();
    assert.equal(disposed.ok, true);
  }
});

test("rejects broken relative links in product documentation", () => {
  assert.deepEqual(findBrokenLinks(), []);
});
