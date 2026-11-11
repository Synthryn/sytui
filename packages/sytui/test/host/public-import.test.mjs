import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const declaration = readFileSync(join(import.meta.dirname, "..", "dist", "index.d.ts"), "utf8");
const runtimeEntry = readFileSync(join(import.meta.dirname, "..", "dist", "index.js"), "utf8");
const packageManifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
);

test("keeps native bridge implementation types private to the host root", async () => {
  const host = await import("../dist/index.js");
  for (const name of [
    "NativeStyleRegistryConstructor",
    "NativeStyleRegistryHandle",
    "NativeStyleRegistryRegistrationInput",
  ]) {
    assert.equal(name in host, false, `private host type leaked at runtime: ${name}`);
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("allows publication coordination only through the private host subpath", () => {
  assert.deepEqual(packageManifest.exports["./_private/native-input-publication"], {
    types: "./dist/native-input-publication-private.d.ts",
    import: "./dist/native-input-publication-private.bundle.js",
  });
  for (const name of [
    "MAX_NATIVE_INPUT_ADMISSIONS",
    "NativeInputIdleError",
    "NativeInputDisposalError",
    "attachNativeRecordHitTest",
    "getNativeInputPublicationTransport",
    "registerNativeInputPublicationTransport",
  ]) {
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
    assert.doesNotMatch(runtimeEntry, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("keeps native StyleIR options public with its factory", () => {
  assert.match(
    declaration,
    /export type \{ NativeStyleRegistryOptions \} from "\.\/style-registry\.ts";/u,
  );
});

test("does not expose the removed application entry points", async () => {
  const host = await import("../dist/index.js");
  for (const name of ["createApp", "runApp"]) {
    assert.equal(name in host, false, `removed host-node export is still public: ${name}`);
  }
  assert.equal(typeof host.createTerminalAppFacade, "function");
});

test("keeps supported native bridge factories public", async () => {
  const host = await import("../dist/index.js");
  for (const name of ["createNativeStyleRegistry", "nativeStyleRegistry"]) {
    assert.equal(typeof host[name], "function", `missing host export: ${name}`);
  }
});

test("shares private admission identity with the Core root and host dispatch", async () => {
  const core = await import("../../src/core/index.ts");
  const admission = await import("../../src/core/interaction-admission-private.ts");
  const host = await import("../dist/index.js");
  assert.equal("admitInteractionInput" in core, false);
  const dispatcher = new core.EventDispatcher();
  assert.equal(
    dispatcher.registerTarget({
      nodeId: 1n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok,
    true,
  );
  const denial = Object.freeze({
    code: "interaction-target-invalid",
    operation: "interaction.admission",
    expected: ["current admission"],
    received: ["revoked admission"],
    remedy: "admit fresh input",
    severity: "error",
    redacted: true,
  });
  const input = admission.admitInteractionInput(
    { kind: "keyboard", sequence: [{ key: "Enter" }] },
    () => ({ ok: false, error: denial }),
  );
  let called = 0;
  assert.equal(
    dispatcher.addListener(1n, "target", () => {
      called += 1;
    }).ok,
    true,
  );
  assert.deepEqual(dispatcher.dispatch(1n, input), { ok: false, error: denial });
  assert.equal(called, 0);
  assert.equal(typeof host.InputInteractionHost, "function");
  const callbacks = [];
  const focus = new core.FocusManager();
  const hostDispatcher = new core.EventDispatcher();
  const interaction = new host.InputInteractionHost({
    commands: new core.CommandRegistry(),
    dispatcher: hostDispatcher,
    focus,
    hitTester: new core.HitTester(),
    onKeyAsync: () => true,
  });
  const accessibility = core.createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  assert.equal(accessibility.ok, true);
  assert.equal(
    interaction.replaceArtifacts({
      accessibility: accessibility.value,
      bindings: [
        {
          id: "activate",
          title: "Activate",
          source: "focused-component",
          keyboardRoutes: [{ keys: [{ key: "Enter" }] }],
        },
      ],
      focusOrder: [1n],
      focusScopes: [{ id: "root", nodeIds: [1n] }],
      hitRegions: [],
      parents: [{ childId: 1n, parentId: null }],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          nodeId: 1n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
      ],
    }).ok,
    true,
  );
  const bridge = new host.NativeInteractionRouteBridge({
    interaction,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  const commit = {
    acknowledged: true,
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    viewport: { columns: 80, rows: 24 },
  };
  const evidence = {
    sessionGeneration: "1",
    sceneRevision: "1",
    commit,
    targets: [{ session: 1n, node: 1n, generation: 1n }],
  };
  assert.equal(bridge.publish(evidence).ok, true);
  const routedDispatcher = hostDispatcher;
  assert.equal(
    routedDispatcher.addListener(1n, "target", () => {
      callbacks.push("first");
      assert.equal(
        bridge.publish({ ...evidence, commit: { ...commit, transaction: "2" } }).ok,
        true,
      );
    }).ok,
    true,
  );
  assert.equal(
    routedDispatcher.addListener(1n, "target", () => {
      callbacks.push("stale-second");
    }).ok,
    true,
  );
  const results = await bridge.dispatchInputRecordsBatchAsync(
    [
      {
        sequence: "1",
        routeGeneration: "native-1",
        target: null,
        event: { type: "key", key: "Enter", modifiers: [], routeGeneration: "native-1" },
      },
    ],
    [{ sequence: "1", admissionId: "1", transaction: "1", sceneRevision: "1", rootEpoch: "1" }],
  );
  assert.deepEqual(callbacks, ["first"]);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].error.code, "interaction-target-invalid");
  bridge.close();
  await interaction.close();
});
