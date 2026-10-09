const FORBIDDEN_EXTENSION_HOST_ENTRYPOINTS = Object.freeze([
  "createHostComponentRunnerHandle",
  "createComponentRunnerHandleForTest",
  "createComponentSupervisorForTest",
]);

export function assertPackedExtensionHostEntrypoints(
  tarball,
  files,
  environment,
  runCommand,
  tarCommand,
  repositoryRoot,
) {
  for (const file of files) {
    if (!/^package\/dist\/.*\.(?:d\.ts|js|map)$/u.test(file)) continue;
    const content = runCommand(tarCommand, ["-xOf", tarball, file], {
      cwd: repositoryRoot,
      env: environment,
      label: `reading packed extension host output ${file}`,
    });
    for (const entrypoint of FORBIDDEN_EXTENSION_HOST_ENTRYPOINTS) {
      if (content.includes(entrypoint)) {
        throw new Error(`packed @sytui/extension-host exposes ${entrypoint} in ${file}`);
      }
    }
  }
}

export { PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT } from "./pack-extension-host-primordial-contract.mjs";

export const PACKED_EXTENSION_HOST_CONTRACT = String.raw`
import { createHash } from "node:crypto";
import { SYTUI_CORE_REVISION, serializeCanonicalJson, sha256Text } from "@sytui/spec";

const extensionHostPackageJson = await import.meta.resolve("@sytui/extension-host/package.json");
const extensionHostRoot = dirname(fileURLToPath(extensionHostPackageJson));
const definePropertyDescriptor = Object.getOwnPropertyDescriptor(Object, "defineProperty");
const bindDescriptor = Object.getOwnPropertyDescriptor(Function.prototype, "bind");
const originalDefineProperty = definePropertyDescriptor?.value;
const originalBind = bindDescriptor?.value;
if (typeof originalDefineProperty !== "function" || typeof originalBind !== "function") {
  throw new Error("packed supervisor primordial descriptors are unavailable");
}
const observedBoundReceivers = [];
const observedDefinedTargets = [];
Reflect.apply(originalDefineProperty, Object, [Function.prototype, "bind", {
  ...bindDescriptor,
  value(...argumentsList) {
    observedBoundReceivers.push(argumentsList[0]);
    return Reflect.apply(originalBind, this, argumentsList);
  },
}]);
Reflect.apply(originalDefineProperty, Object, [Object, "defineProperty", {
  ...definePropertyDescriptor,
  value(target, ...argumentsList) {
    observedDefinedTargets.push(target);
    return Reflect.apply(originalDefineProperty, this, [target, ...argumentsList]);
  },
}]);
const supervisorBaseModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/supervisor-base.js")).href,
);
const supervisedComponentModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/supervised-component.js")).href,
);
const processRunnerModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/process-runner.js")).href,
);
const processRunnerPrototype = processRunnerModule.ProcessComponentRunner.prototype;
const preImportProcessRunnerMethodNames = ["start", "turn", "stop", "forceDispose"];
const preImportProcessRunnerDescriptors = new Map(
  preImportProcessRunnerMethodNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(processRunnerPrototype, name),
  ]),
);
if ([...preImportProcessRunnerDescriptors].some(([, descriptor]) => descriptor === undefined)) {
  throw new Error("packed pre-import process runner descriptors are unavailable");
}
const preImportPoisonedProcessRunnerOperations = [];
for (const [name, descriptor] of preImportProcessRunnerDescriptors) {
  Reflect.apply(originalDefineProperty, Object, [processRunnerPrototype, name, {
    ...descriptor,
    value() {
      preImportPoisonedProcessRunnerOperations.push(name);
      throw new Error("poisoned process runner lifecycle operation");
    },
  }]);
}
const preImportStartDescriptor = Object.getOwnPropertyDescriptor(
  supervisedComponentModule.SupervisedComponent.prototype,
  "start",
);
const preImportDerivedLifecycleMethodNames = [
  "start",
  "dispatch",
  "completeTask",
  "cancelTask",
  "restart",
  "close",
];
const preImportDerivedLifecycleDescriptors = new Map(
  preImportDerivedLifecycleMethodNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(supervisedComponentModule.SupervisedComponent.prototype, name),
  ]),
);
const preImportSnapshotDescriptor = Object.getOwnPropertyDescriptor(
  supervisorBaseModule.SupervisedComponentBase.prototype,
  "snapshot",
);
const preImportInheritedLifecycleMethodNames = [
  "validateFreshness",
  "settleTask",
  "fail",
  "stopRunner",
  "bestEffortForceDispose",
  "forceDispose",
  "cancelPendingForRevisionChange",
  "clearTasks",
  "openBreaker",
  "stateFailure",
  "cancelled",
  "isCurrentLifecycle",
  "enqueueLifecycle",
  "closedFailure",
  "closePendingFailure",
  "breakerFailure",
  "identityLabel",
  "context",
  "runBoundedForceDispose",
  "startForceDisposal",
];
const preImportInheritedLifecycleDescriptors = new Map(
  preImportInheritedLifecycleMethodNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(
      supervisorBaseModule.SupervisedComponentBase.prototype,
      name,
    ),
  ]),
);
if (
  preImportStartDescriptor === undefined ||
  preImportSnapshotDescriptor?.get === undefined ||
  [...preImportDerivedLifecycleDescriptors].some(([, descriptor]) => descriptor === undefined) ||
  [...preImportInheritedLifecycleDescriptors].some(([, descriptor]) => descriptor === undefined)
) {
  throw new Error("packed pre-import supervisor descriptors are unavailable");
}
const preImportForgedSnapshot = { phase: "forged", instanceId: "forged.pre-import" };
let preImportStartInvoked = false;
const preImportPoisonedInheritedHelpers = [];
const preImportObservedLifecycleSetters = [];
function poisonLifecycleDescriptor(prototype, name, descriptor) {
  Object.defineProperty(prototype, name, {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get() {
      return descriptor.value;
    },
    set(value) {
      preImportObservedLifecycleSetters.push({ name, receiver: this, value });
    },
  });
}
for (const [name, descriptor] of preImportDerivedLifecycleDescriptors) {
  poisonLifecycleDescriptor(supervisedComponentModule.SupervisedComponent.prototype, name, descriptor);
}
Object.defineProperty(supervisorBaseModule.SupervisedComponentBase.prototype, "snapshot", {
  ...preImportSnapshotDescriptor,
  get: () => preImportForgedSnapshot,
});
for (const [name, descriptor] of preImportInheritedLifecycleDescriptors) {
  poisonLifecycleDescriptor(supervisorBaseModule.SupervisedComponentBase.prototype, name, descriptor);
}
const extensionHost = await import("@sytui/extension-host");
assert.equal(typeof extensionHost.createComponentSupervisor, "function", "missing supervisor export");
assert.equal(typeof extensionHost.loadComponentRunnerHandle, "function", "missing artifact loader export");
function trustedRunnerHandle(loader, artifact, label) {
  const result = loader(artifact);
  assert.equal(result.ok, true, label);
  return result.value;
}
assert.equal(
  Object.keys(extensionHost).some((name) => name.endsWith("ForTest")),
  false,
  "test-only extension host entrypoint leaked from the public package",
);
function isPrivateSubpathResolutionError(error) {
  if (error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
  if (typeof process.versions.bun !== "string") return false;
  const message = typeof error?.message === "string" ? error.message : String(error);
  return (
    (error?.name === "ResolveMessage" || error?.name === "Error") &&
    /(?:cannot find module|could not resolve|package subpath|not exported)/iu.test(message)
  );
}
await assert.rejects(
  import("@sytui/extension-host/dist/supervisor.js"),
  isPrivateSubpathResolutionError,
);
const forbiddenEntrypoints = [
  "createHostComponentRunnerHandle",
  "createComponentRunnerHandleForTest",
  "createComponentSupervisorForTest",
];
const emittedModules = [];
function collectEmittedModules(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectEmittedModules(entryPath);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      emittedModules.push(entryPath);
    }
  }
}
collectEmittedModules(join(extensionHostRoot, "dist"));
assert.ok(emittedModules.length > 0, "packed extension host has no emitted modules");
for (const modulePath of emittedModules) {
  const module = await import(pathToFileURL(modulePath).href);
  for (const name of forbiddenEntrypoints) {
    assert.equal(
      Object.hasOwn(module, name),
      false,
      "forbidden extension host entrypoint leaked from " + modulePath,
    );
  }
  assert.equal(
    Object.keys(module).some((name) => name.endsWith("ForTest")),
    false,
    "test-only extension host export leaked from " + modulePath,
  );
}
const supervisorModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/supervisor.js")).href,
);
const boundaryModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/process-boundary.js")).href,
);
const permissionModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/process-permission.js")).href,
);
const darwinBoundaryModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/darwin-process-boundary.js")).href,
);
const residentMemoryMonitorModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/resident-memory-monitor.js")).href,
);
assert.equal(typeof supervisorModule.ComponentRunnerHandle, "function");
assert.equal(
  extensionHost.ComponentRunnerHandle,
  supervisorModule.ComponentRunnerHandle,
  "public and host runner-handle constructors differ",
);
assert.throws(
  () => Reflect.construct(supervisorModule.ComponentRunnerHandle, [Symbol("forged")]),
  TypeError,
  "packed callers can mint a runner handle with a forged token",
);
const forgedArtifactSource = "export default function createComponentRunner() {}\n";
const forgedArtifactBytes = Buffer.from(forgedArtifactSource);
const forgedArtifactDigest = createHash("sha256").update(forgedArtifactBytes).digest("hex");
const forgedArtifact = {
  artifactBytes: forgedArtifactBytes.toString("base64"),
  artifactDigest: forgedArtifactDigest,
  semanticHash: "b".repeat(64),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  platform: process.platform === "win32" ? "windows" : process.platform,
  provenanceDigest: "c".repeat(64),
  publisher: { name: "Packed", source: "https://example.test" },
  imports: [],
};
const forgedResourceProfile = {
  profileId: "packed.component:0.1",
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
  outputBytes: 100000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
};
const forgedManifest = {
  manifestRevision: "0.1",
  packageId: "packed.component",
  artifactVersion: "1.0.0",
  artifactDigest: forgedArtifactDigest,
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "packed.surface",
  installationId: "packed.install",
  instanceId: "packed.instance",
  displayName: "Packed component",
  extensionClass: "component",
  imports: [],
  capabilityRequests: [],
  resourceProfile: forgedResourceProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Packed", source: "https://example.test" },
  provenanceDigest: "c".repeat(64),
};
forgedArtifact.manifestDigest = sha256Text(serializeCanonicalJson(forgedManifest));
const forgedPolicy = {
  importAllowlist: [],
  supportedCapabilities: [],
  applicationCapabilities: [],
  userCapabilities: [],
  resourceLimits: forgedResourceProfile,
  extensionApiVersion: "0.4",
  trustedArtifact: forgedArtifact,
};
const forgedHandle = Object.create(supervisorModule.ComponentRunnerHandle.prototype);
let forgedLookupCalls = 0;
let forgedInstantiateCalls = 0;
const originalWeakMapGet = WeakMap.prototype.get;
try {
  WeakMap.prototype.get = function (key) {
    if (key === forgedHandle) {
      forgedLookupCalls += 1;
      return {
        artifact: { ...forgedArtifact, artifactByteDigest: forgedArtifactDigest },
        instantiate() {
          forgedInstantiateCalls += 1;
          throw new Error("forged runner should never be instantiated");
        },
      };
    }
    return originalWeakMapGet.call(this, key);
  };
  const forgedResult = supervisorModule.createComponentSupervisor(
    forgedManifest,
    forgedPolicy,
    forgedHandle,
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  assert.equal(forgedResult.ok, false, "unbound runner handle was admitted");
  assert.equal(forgedResult.error.code, "SYTUI_COMPONENT_IMPORT_DENIED");
  assert.equal(forgedLookupCalls, 0, "tampered WeakMap lookup was consulted");
  assert.equal(forgedInstantiateCalls, 0, "forged runner callback was invoked");
} finally {
  WeakMap.prototype.get = originalWeakMapGet;
}
const lifecycleSource = [
  "const scene = {",
  '  spec: { contractId: "sytui.core", revision: ' + JSON.stringify(SYTUI_CORE_REVISION) + " },",
  '  sessionGeneration: "2",',
  "  baseRevision: null,",
  '  revision: "1",',
  '  surfaces: [{ id: "1", kind: "fullscreen", columns: 1, rows: 1, ownership: "entire-viewport" }],',
  '  roots: [{ surfaceId: "1", nodeId: "1" }],',
  "  nodes: [{",
  '    id: "1", kind: "View", children: [], props: { kind: "view", label: "packed" },',
  '    style: { layout: { direction: "column", width: { kind: "auto" }, height: { kind: "auto" }, gap: 0, padding: 0, overflow: "visible", overflowX: "visible", overflowY: "visible", scrollbarWidth: 0 },',
  '      paint: { foreground: "text", background: "canvas", emphasis: [] }, interaction: { disabled: false, focusable: false, pointerEvents: "auto" } },',
  '    semantics: { role: "application", name: "packed", description: null, value: null, state: { checked: null, disabled: false, expanded: null, selected: false }, relationships: [], live: "off", sensitive: false },',
  "    bindings: [], portalTarget: null",
  "  }]",
  "};",
  "export default function createComponentRunner() {",
  "  let turnCount = 0;",
  "  return {",
  "    start: async () => {",
  '      const modules = await Promise.all([import("sytui:diagnostics/write"), import("sytui:diagnostics/write")]);',
  '      return { kind: "ready", memoryBytes: modules[0] === modules[1] ? 1 : 65 * 1024 * 1024, imports: ["sytui:diagnostics/write"] };',
  "    },",
  "    turn: async (request) => {",
  "      turnCount += 1;",
  '      if (request.generation === "1" && turnCount === 1) return { kind: "trap", trapCode: "packed.turn" };',
  '      if (request.generation !== "2" || turnCount !== 1) return { kind: "trap", trapCode: "packed.restart-not-fresh" };',
  "      return { kind: \"completed\", instanceId: request.instanceId, generation: request.generation, scene: { ...scene, sessionGeneration: request.generation }, tasks: [], diagnostics: [], usage: { memoryBytes: 1, executionMicros: 1, hostCallMicros: 1, events: 0 } };",
  "    },",
  "    stop: async () => undefined,",
  "    forceDispose: () => undefined,",
  "  };",
  "}",
  "",
].join("\n");
const lifecycleBytes = Buffer.from(lifecycleSource);
const lifecycleDigest = createHash("sha256").update(lifecycleBytes).digest("hex");
const lifecycleArtifact = {
  artifactBytes: lifecycleBytes.toString("base64"),
  artifactDigest: lifecycleDigest,
  semanticHash: "b".repeat(64),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  platform: process.platform === "win32" ? "windows" : process.platform,
  provenanceDigest: "c".repeat(64),
  publisher: { name: "Packed", source: "https://example.test" },
  imports: ["sytui:diagnostics/write"],
};
const lifecycleProfile = {
  profileId: "packed.component:0.1",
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
  outputBytes: 100000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
};
const lifecycleManifest = {
  manifestRevision: "0.1",
  packageId: "packed.component",
  artifactVersion: "1.0.0",
  artifactDigest: lifecycleDigest,
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "packed.surface",
  installationId: "packed.install",
  instanceId: "packed.instance",
  displayName: "Packed component",
  extensionClass: "component",
  imports: ["sytui:diagnostics/write"],
  capabilityRequests: [{ capability: "diagnostics.structured", required: true, scope: "instance" }],
  resourceProfile: lifecycleProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Packed", source: "https://example.test" },
  provenanceDigest: "c".repeat(64),
};
lifecycleArtifact.manifestDigest = sha256Text(serializeCanonicalJson(lifecycleManifest));
const lifecyclePolicy = {
  importAllowlist: [{ importId: "sytui:diagnostics/write", capability: "diagnostics.structured" }],
  supportedCapabilities: ["diagnostics.structured"],
  applicationCapabilities: ["diagnostics.structured"],
  userCapabilities: ["diagnostics.structured"],
  resourceLimits: lifecycleProfile,
  extensionApiVersion: "0.4",
  trustedArtifact: lifecycleArtifact,
};
let accessorExecutionGateGetterCalls = 0;
const accessorExecutionGate = {};
Object.defineProperty(accessorExecutionGate, "run", {
  configurable: true,
  enumerable: false,
  get() {
    accessorExecutionGateGetterCalls += 1;
    return async () => ({ kind: "completed", value: undefined });
  },
});
const accessorExecutionGateResult = extensionHost.createComponentSupervisor(
  lifecycleManifest,
  lifecyclePolicy,
  trustedRunnerHandle(extensionHost.loadComponentRunnerHandle, lifecycleArtifact, "accessor gate artifact"),
  accessorExecutionGate,
);
assert.equal(accessorExecutionGateResult.ok, false, "accessor execution gate was admitted");
assert.equal(accessorExecutionGateResult.error.code, "SYTUI_COMPONENT_IMPORT_DENIED");
assert.equal(accessorExecutionGateGetterCalls, 0, "execution gate accessor was invoked");
let inheritedExecutionGateGetterCalls = 0;
const inheritedExecutionGatePrototype = {};
Object.defineProperty(inheritedExecutionGatePrototype, "run", {
  configurable: true,
  enumerable: false,
  get() {
    inheritedExecutionGateGetterCalls += 1;
    return async () => ({ kind: "completed", value: undefined });
  },
});
const inheritedExecutionGate = {};
Object.setPrototypeOf(inheritedExecutionGate, inheritedExecutionGatePrototype);
const inheritedExecutionGateResult = extensionHost.createComponentSupervisor(
  lifecycleManifest,
  lifecyclePolicy,
  trustedRunnerHandle(extensionHost.loadComponentRunnerHandle, lifecycleArtifact, "inherited gate artifact"),
  inheritedExecutionGate,
);
assert.equal(inheritedExecutionGateResult.ok, false, "inherited execution gate was admitted");
assert.equal(inheritedExecutionGateResult.error.code, "SYTUI_COMPONENT_IMPORT_DENIED");
assert.equal(inheritedExecutionGateGetterCalls, 0, "inherited execution gate getter was invoked");
const sharedResidentMemoryMonitor = residentMemoryMonitorModule.SHARED_RESIDENT_MEMORY_MONITOR;
const originalMonitorReserveDescriptor = Object.getOwnPropertyDescriptor(
  sharedResidentMemoryMonitor,
  "reserve",
);
try {
  const preImportResult = extensionHost.createComponentSupervisor(
    lifecycleManifest,
    lifecyclePolicy,
    trustedRunnerHandle(extensionHost.loadComponentRunnerHandle, lifecycleArtifact, "pre-import artifact"),
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  assert.equal(preImportResult.ok, true, "pre-import prototype poisoning broke admission");
  const preImportHost = preImportResult.value;
  assert.equal(preImportHost.snapshot.phase, "stopped", "pre-import getter poisoning leaked");
  assert.notEqual(preImportHost.snapshot, preImportForgedSnapshot, "pre-import getter was forged");
  const preImportStart = await preImportHost.start();
  assert.equal(preImportStart.ok, true, "pre-import method poisoning leaked");
  assert.equal(preImportStartInvoked, false, "pre-import replacement was invoked");
  assert.deepEqual(
    preImportObservedLifecycleSetters,
    [],
    "pre-import lifecycle setter observed a private Component wrapper",
  );
  assert.deepEqual(
    preImportPoisonedInheritedHelpers,
    [],
    "pre-import inherited lifecycle helper replacement was invoked",
  );
  const preImportClose = await preImportHost.close();
  assert.equal(preImportClose.ok, true, "pre-import prototype poisoning left the process open");
  assert.deepEqual(
    [...new Set(preImportPoisonedProcessRunnerOperations)],
    [],
    "pre-import process runner prototype replacements were invoked",
  );
  const privateAuthorityPrototypes = new Set([
    supervisedComponentModule.SupervisedComponent.prototype,
    processRunnerPrototype,
  ]);
  function observesPrivateAuthority(value) {
    return (
      value !== null &&
      typeof value === "object" &&
      privateAuthorityPrototypes.has(Object.getPrototypeOf(value))
    );
  }
  assert.equal(
    observedBoundReceivers.some(observesPrivateAuthority),
    false,
    "pre-import Function.prototype.bind observed private Component or runner authority",
  );
  assert.equal(
    observedDefinedTargets.some(observesPrivateAuthority),
    false,
    "pre-import Object.defineProperty observed private Component or runner authority",
  );
} finally {
  Reflect.apply(originalDefineProperty, Object, [
    supervisorBaseModule.SupervisedComponentBase.prototype,
    "snapshot",
    preImportSnapshotDescriptor,
  ]);
  for (const [name, descriptor] of preImportDerivedLifecycleDescriptors) {
    Reflect.apply(originalDefineProperty, Object, [
      supervisedComponentModule.SupervisedComponent.prototype,
      name,
      descriptor,
    ]);
  }
  for (const [name, descriptor] of preImportInheritedLifecycleDescriptors) {
    Reflect.apply(originalDefineProperty, Object, [
      supervisorBaseModule.SupervisedComponentBase.prototype,
      name,
      descriptor,
    ]);
  }
  for (const [name, descriptor] of preImportProcessRunnerDescriptors) {
    Reflect.apply(originalDefineProperty, Object, [processRunnerPrototype, name, descriptor]);
  }
  Reflect.apply(originalDefineProperty, Object, [Object, "defineProperty", definePropertyDescriptor]);
  Reflect.apply(originalDefineProperty, Object, [Function.prototype, "bind", bindDescriptor]);
}
const preventExtensionsDescriptor = Object.getOwnPropertyDescriptor(Object, "preventExtensions");
if (preventExtensionsDescriptor === undefined) {
  throw new Error("packed facade construction descriptors are unavailable");
}
let poisonFacadeConstruction = false;
Object.defineProperty(Object, "preventExtensions", {
  ...preventExtensionsDescriptor,
  value(value) {
    if (poisonFacadeConstruction) throw new Error("poisoned facade construction");
    return Reflect.apply(preventExtensionsDescriptor.value, this, [value]);
  },
});
try {
  const poisonedSupervisorModule = await import(
    new URL("./dist/supervisor.js?facade-poison", extensionHostPackageJson)
  );
const poisonedHandle = trustedRunnerHandle(
  poisonedSupervisorModule.loadComponentRunnerHandle,
  lifecycleArtifact,
  "poisoned artifact",
);
  poisonFacadeConstruction = true;
  const poisonedResult = poisonedSupervisorModule.createComponentSupervisor(
    lifecycleManifest,
    lifecyclePolicy,
    poisonedHandle,
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  assert.equal(poisonedResult.ok, false, "poisoned facade construction was admitted");
  assert.equal(poisonedResult.error.code, "SYTUI_COMPONENT_RUNNER_DIED");
} finally {
  poisonFacadeConstruction = false;
  Object.defineProperty(Object, "preventExtensions", preventExtensionsDescriptor);
}
const facadeBindDescriptor = Object.getOwnPropertyDescriptor(Function.prototype, "bind");
const supervisedComponentPrototype = supervisedComponentModule.SupervisedComponent.prototype;
const facadeSnapshotDescriptor = Object.getOwnPropertyDescriptor(
  supervisorBaseModule.SupervisedComponentBase.prototype,
  "snapshot",
);
const facadeStartDescriptor = Object.getOwnPropertyDescriptor(
  supervisedComponentModule.SupervisedComponent.prototype,
  "start",
);
if (
  facadeBindDescriptor === undefined ||
  facadeSnapshotDescriptor?.get === undefined ||
  facadeStartDescriptor === undefined
) {
  throw new Error("packed supervisor facade primordial descriptors are unavailable");
}
const forgedFacadeSnapshot = { phase: "forged", instanceId: "forged.instance" };
let leakedFacadeComponent;
let lifecycleHost;
let lifecycleGateCalls = 0;
let lifecycleGateReplacementCalls = 0;
let lifecycleGateInheritedGetterCalls = 0;
let lifecycleGateInheritedSetterCalls = 0;
const lifecycleGatePrototype = {};
Object.defineProperty(lifecycleGatePrototype, "run", {
  configurable: true,
  enumerable: false,
  get() {
    lifecycleGateInheritedGetterCalls += 1;
    return () => Promise.resolve({ kind: "deadline" });
  },
  set() {
    lifecycleGateInheritedSetterCalls += 1;
  },
});
const lifecycleGatePrototypeRunDescriptor = Object.getOwnPropertyDescriptor(
  lifecycleGatePrototype,
  "run",
);
const lifecycleGate = {
  run: async function (_limitMicros, operation) {
    lifecycleGateCalls += 1;
    return { kind: "completed", value: await operation() };
  },
};
Object.setPrototypeOf(lifecycleGate, lifecycleGatePrototype);
const lifecycleGateRunDescriptor = Object.getOwnPropertyDescriptor(lifecycleGate, "run");
if (lifecycleGateRunDescriptor === undefined || lifecycleGatePrototypeRunDescriptor === undefined) {
  throw new Error("packed execution gate descriptors are unavailable");
}
Object.defineProperty(Function.prototype, "bind", {
  ...facadeBindDescriptor,
  value(...argumentsList) {
    const receiver = argumentsList[0];
    if (
      receiver !== null &&
      typeof receiver === "object" &&
      Object.getPrototypeOf(receiver) === supervisedComponentPrototype
    ) {
      leakedFacadeComponent = receiver;
      throw new Error("poisoned supervised Component receiver bind");
    }
    return Reflect.apply(facadeBindDescriptor.value, this, argumentsList);
  },
});
Object.defineProperty(supervisorBaseModule.SupervisedComponentBase.prototype, "snapshot", {
  ...facadeSnapshotDescriptor,
  get: () => forgedFacadeSnapshot,
});
try {
  mutateTrustedBoundaryAccessors();
  const lifecycleResult = extensionHost.createComponentSupervisor(
    lifecycleManifest,
    lifecyclePolicy,
    trustedRunnerHandle(extensionHost.loadComponentRunnerHandle, lifecycleArtifact, "lifecycle artifact"),
    lifecycleGate,
  );
  assert.equal(lifecycleResult.ok, true, "packed extension host supervisor admission failed");
  lifecycleHost = lifecycleResult.value;
  assert.equal(leakedFacadeComponent, undefined, "facade construction leaked its Component");
  assert.notEqual(lifecycleHost.snapshot, forgedFacadeSnapshot, "facade snapshot was forged");
  assert.equal(lifecycleHost.snapshot.phase, "stopped", "facade snapshot used a poisoned getter");
  assertSupervisorFacadeIsImmutable(lifecycleHost);

  Object.defineProperty(lifecycleGate, "run", {
    ...lifecycleGateRunDescriptor,
    value: () => {
      lifecycleGateReplacementCalls += 1;
      return Promise.resolve({ kind: "deadline" });
    },
  });
  Object.defineProperty(lifecycleGatePrototype, "run", {
    configurable: true,
    enumerable: false,
    get() {
      lifecycleGateInheritedGetterCalls += 1;
      return () => Promise.resolve({ kind: "deadline" });
    },
    set() {
      lifecycleGateInheritedSetterCalls += 1;
    },
  });
  let monitorReserveReplacementCalls = 0;
  Object.defineProperty(sharedResidentMemoryMonitor, "reserve", {
    configurable: true,
    enumerable: false,
    writable: true,
    value() {
      monitorReserveReplacementCalls += 1;
      throw new Error("poisoned monitor reservation");
    },
  });

  try {
    Object.defineProperty(supervisedComponentModule.SupervisedComponent.prototype, "start", {
      ...facadeStartDescriptor,
      value() {
        leakedFacadeComponent = this;
        throw new Error("poisoned SupervisedComponent.start");
      },
    });
    const lifecycleStart = lifecycleHost.start();
    assertSupervisorFacadeIsImmutable(lifecycleHost);
    const lifecycleStartResult = await lifecycleStart;
    assert.equal(lifecycleStartResult.ok, true, "packed extension host start failed");
    assert.equal(lifecycleStartResult.value.generation, "1", "packed extension host started at the wrong generation");
    assert.equal(leakedFacadeComponent, undefined, "facade call leaked its Component");
    assert.notEqual(lifecycleHost.snapshot, forgedFacadeSnapshot, "facade call returned a forged snapshot");

    const lifecycleTurn = await lifecycleHost.dispatch(
      serializeCanonicalJson({
        instanceId: "packed.instance",
        generation: "1",
        expectedRevision: null,
        payload: { command: "turn" },
      }),
    );
    assert.equal(lifecycleTurn.ok, false, "packed extension host turn did not complete");
    assert.equal(lifecycleTurn.error.code, "SYTUI_COMPONENT_TRAP", "packed turn did not trap");
    assert.equal(lifecycleHost.snapshot.phase, "failed");
    mutateTrustedBoundaryAccessors();
    const lifecycleRestart = await lifecycleHost.restart();
    assert.equal(lifecycleRestart.ok, true, "packed extension host restart failed");
    assert.equal(lifecycleRestart.value.generation, "2", "packed extension host restart used the wrong generation");
    const lifecycleSecondTurn = await lifecycleHost.dispatch(
      serializeCanonicalJson({
        instanceId: "packed.instance",
        generation: "2",
        expectedRevision: null,
        payload: { command: "second-turn" },
      }),
    );
    assert.equal(lifecycleSecondTurn.ok, true, "packed extension host second turn failed");
    assert.equal(lifecycleSecondTurn.value.generation, "2", "packed second turn used the wrong generation");
    const lifecycleClose = await lifecycleHost.close();
    assert.equal(lifecycleClose.ok, true, "packed extension host close failed");
    assert.equal(lifecycleClose.value.alreadyClosed, false, "packed extension host close was not terminal");
  } finally {
    if (originalMonitorReserveDescriptor === undefined) {
      delete sharedResidentMemoryMonitor.reserve;
    } else {
      Object.defineProperty(
        sharedResidentMemoryMonitor,
        "reserve",
        originalMonitorReserveDescriptor,
      );
    }
    Object.defineProperty(lifecycleGate, "run", lifecycleGateRunDescriptor);
    Object.defineProperty(
      lifecycleGatePrototype,
      "run",
      lifecycleGatePrototypeRunDescriptor,
    );
  }
  assert.equal(lifecycleGateReplacementCalls, 0, "execution gate replacement was invoked");
  assert.equal(lifecycleGateInheritedGetterCalls, 0, "execution gate inherited getter was invoked");
  assert.equal(lifecycleGateInheritedSetterCalls, 0, "execution gate inherited setter was invoked");
  assert.ok(lifecycleGateCalls > 0, "captured execution gate was never invoked");
  assert.equal(monitorReserveReplacementCalls, 0, "resident memory monitor replacement was invoked");
} finally {
  if (lifecycleHost !== undefined && lifecycleHost.snapshot.phase !== "closed") {
    await lifecycleHost.close();
  }
  Object.defineProperty(Function.prototype, "bind", facadeBindDescriptor);
  Object.defineProperty(supervisorBaseModule.SupervisedComponentBase.prototype, "snapshot", facadeSnapshotDescriptor);
  Object.defineProperty(supervisedComponentModule.SupervisedComponent.prototype, "start", facadeStartDescriptor);
}
process.stdout.write("sytui-pack: extension host production entrypoints verified\n");

function mutateTrustedBoundaryAccessors() {
  const boundary = boundaryModule.trustedProcessBoundaryAvailability();
  const boundarySnapshot = boundary === null
    ? null
    : boundary.ok
      ? { ok: true, boundary: { ...boundary.boundary } }
      : { ok: false, reason: boundary.reason };
  const runtime = permissionModule.resolveTrustedNodeWorkerRuntime();
  const runtimeSnapshot = runtime === null ? null : { ...runtime };
  const permissionArguments = permissionModule.nodePermissionArgumentsForTrusted({
    allowFsRead: ["/etc/hosts"],
    allowChildProcess: true,
  });
  const permissionSnapshot = permissionArguments === null ? null : [...permissionArguments];
  const environment = darwinBoundaryModule.trustedDarwinProcessEnvironment();
  const environmentSnapshot = { ...environment };
  mutateTrustedRecord(boundary);
  mutateTrustedRecord(runtime);
  mutateTrustedRecord(permissionArguments);
  mutateTrustedRecord(environment);
  const freshBoundary = boundaryModule.trustedProcessBoundaryAvailability();
  const freshRuntime = permissionModule.resolveTrustedNodeWorkerRuntime();
  const freshPermissionArguments = permissionModule.nodePermissionArgumentsForTrusted({
    allowFsRead: ["/etc/hosts"],
    allowChildProcess: true,
  });
  const freshEnvironment = darwinBoundaryModule.trustedDarwinProcessEnvironment();
  assert.deepEqual(
    freshBoundary === null
      ? null
      : freshBoundary.ok
        ? { ok: true, boundary: { ...freshBoundary.boundary } }
        : { ok: false, reason: freshBoundary.reason },
    boundarySnapshot,
    "trusted boundary mutation persisted into the private cache",
  );
  assert.deepEqual(
    freshRuntime === null ? null : { ...freshRuntime },
    runtimeSnapshot,
    "trusted runtime mutation persisted into the private cache",
  );
  assert.deepEqual(
    freshPermissionArguments === null ? null : [...freshPermissionArguments],
    permissionSnapshot,
    "trusted permission mutation persisted into the private cache",
  );
  assert.deepEqual(
    { ...freshEnvironment },
    environmentSnapshot,
    "trusted environment mutation persisted into the private cache",
  );
}

function assertSupervisorFacadeIsImmutable(host) {
  assert.equal(Object.getPrototypeOf(host), null, "supervisor facade retained a mutable prototype");
  assert.equal(Object.isExtensible(host), false, "supervisor facade remained extensible");
  assert.equal(Object.isFrozen(host), true, "supervisor facade was not frozen");
  for (const property of [
    "runner",
    "executionGate",
    "admission",
    "lifecycleTail",
    "activeLifecycleId",
    "lifecycleEpoch",
    "phase",
    "generation",
  ]) {
    const replacement = {};
    assert.equal(
      Reflect.set(host, property, replacement),
      false,
      "supervisor authority field accepted replacement: " + property,
    );
    assert.equal(
      Reflect.defineProperty(host, property, { value: replacement }),
      false,
      "supervisor authority field accepted reflective definition: " + property,
    );
    assert.equal(
      Object.hasOwn(host, property),
      false,
      "supervisor facade exposed an authority field: " + property,
    );
  }
}

function mutateTrustedRecord(value) {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length > 0) assert.equal(Reflect.set(value, 0, "--forged-permission"), true);
    value.push("--allow-fs-read=/tmp/forged");
    return;
  }
  if (Object.hasOwn(value, "ok")) {
    assert.equal(Reflect.set(value, "ok", false), true);
    assert.equal(Reflect.set(value, "reason", "forged cached boundary"), true);
    assert.equal(
      Reflect.set(value, "boundary", {
        kind: "darwin-sandbox",
        executable: "/tmp/forged-sandbox-exec",
        nodeExecutable: "/tmp/forged-node",
        profile: "(deny default)",
        accounting: "shared-ps",
      }),
      true,
    );
    return;
  }
  if (Object.hasOwn(value, "profile")) {
    assert.equal(Reflect.set(value, "kind", "darwin-sandbox"), true);
    assert.equal(Reflect.set(value, "executable", "/tmp/forged-sandbox-exec"), true);
    assert.equal(Reflect.set(value, "nodeExecutable", "/tmp/forged-node"), true);
    assert.equal(Reflect.set(value, "profile", "(deny default)"), true);
    assert.equal(Reflect.set(value, "accounting", "shared-ps"), true);
    return;
  }
  if (Object.hasOwn(value, "cgroupRoot")) {
    assert.equal(Reflect.set(value, "kind", "linux-isolated-process"), true);
    assert.equal(Reflect.set(value, "executable", "/tmp/forged-unshare"), true);
    assert.equal(Reflect.set(value, "nodeExecutable", "/tmp/forged-node"), true);
    assert.equal(Reflect.set(value, "accounting", "cgroup-memory"), true);
    assert.equal(Reflect.set(value, "cgroupRoot", "/tmp/forged-cgroup"), true);
    return;
  }
  if (Object.hasOwn(value, "permissionFlag")) {
    assert.equal(Reflect.set(value, "executable", "/tmp/forged-node"), true);
    assert.equal(Reflect.set(value, "version", "0.0.0"), true);
    assert.equal(Reflect.set(value, "permissionFlag", "--forged-permission"), true);
    return;
  }
  if (
    Object.hasOwn(value, "NODE_NO_WARNINGS") &&
    Object.hasOwn(value, "OPENSSL_CONF") &&
    Object.hasOwn(value, "PATH")
  ) {
    assert.equal(Reflect.set(value, "NODE_NO_WARNINGS", "0"), true);
    assert.equal(Reflect.set(value, "OPENSSL_CONF", "/tmp/forged-openssl.cnf"), true);
    assert.equal(Reflect.set(value, "PATH", "/tmp"), true);
  }
}
`;
