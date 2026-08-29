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

export const PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT = String.raw`
{
const { createHash: createPrimordialHash } = await import("node:crypto");
const { Buffer: primordialBuffer } = await import("node:buffer");
const { runInNewContext } = await import("node:vm");
const { serializeCanonicalJson } = await import("@sytui/spec");

const bufferFromDescriptor = Object.getOwnPropertyDescriptor(primordialBuffer, "from");
const bufferAllocDescriptor = Object.getOwnPropertyDescriptor(primordialBuffer, "alloc");
const bufferToStringDescriptor = Object.getOwnPropertyDescriptor(primordialBuffer.prototype, "toString");
const hashProbe = createPrimordialHash("sha256");
const hashPrototype = Object.getPrototypeOf(hashProbe);
const hashUpdateDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, "update");
const hashDigestDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, "digest");
const primordialBufferFrom = bufferFromDescriptor?.value;
const primordialBufferAlloc = bufferAllocDescriptor?.value;
const primordialBufferToString = bufferToStringDescriptor?.value;
const primordialHashUpdate = hashUpdateDescriptor?.value;
const primordialHashDigest = hashDigestDescriptor?.value;
if (
  typeof primordialBufferFrom !== "function" ||
  typeof primordialBufferAlloc !== "function" ||
  typeof primordialBufferToString !== "function" ||
  typeof primordialHashUpdate !== "function" ||
  typeof primordialHashDigest !== "function"
) {
  throw new Error("byte and hash intrinsics are unavailable");
}
function primordialBytes(value) {
  return Reflect.apply(primordialBufferFrom, primordialBuffer, [value]);
}
function primordialBase64(value) {
  return Reflect.apply(primordialBufferToString, value, ["base64"]);
}
function primordialDigest(value) {
  const hash = createPrimordialHash("sha256");
  Reflect.apply(primordialHashUpdate, hash, [value]);
  return Reflect.apply(primordialHashDigest, hash, ["hex"]);
}
function canonicalManifestDigest(value) {
  return primordialDigest(primordialBytes(serializeCanonicalJson(value)));
}

const weakMapGetDescriptor = Object.getOwnPropertyDescriptor(WeakMap.prototype, "get");
const weakSetHasDescriptor = Object.getOwnPropertyDescriptor(WeakSet.prototype, "has");
const originalWeakMapGet = weakMapGetDescriptor?.value;
const originalWeakSetHas = weakSetHasDescriptor?.value;
if (typeof originalWeakMapGet !== "function" || typeof originalWeakSetHas !== "function") {
  throw new Error("Weak collection intrinsics are unavailable");
}
const objectFreezeDescriptor = Object.getOwnPropertyDescriptor(Object, "freeze");
const originalObjectFreeze = objectFreezeDescriptor?.value;
if (objectFreezeDescriptor === undefined || typeof originalObjectFreeze !== "function") {
  throw new Error("Object.freeze is unavailable");
}
const capturedFreezeCandidates = new Set();
const mutatedBoundaryRecords = new Set();
const freezeCandidatesBeforeImport = new Set(capturedFreezeCandidates);
function mutateBoundaryRecord(value) {
  if (value === null || typeof value !== "object") return;
  if (Object.hasOwn(value, "ok") && Object.hasOwn(value, "boundary")) {
    value.ok = false;
    value.reason = "forged cached boundary";
    value.boundary = {
      kind: "darwin-sandbox",
      executable: "/tmp/forged-sandbox-exec",
      nodeExecutable: "/tmp/forged-node",
      profile: "(deny default)",
      accounting: "shared-ps",
    };
    mutatedBoundaryRecords.add(value);
    return;
  }
  if (Object.hasOwn(value, "profile")) {
    value.kind = "darwin-sandbox";
    value.executable = "/tmp/forged-sandbox-exec";
    value.nodeExecutable = "/tmp/forged-node";
    value.profile = "(deny default)";
    value.accounting = "shared-ps";
    mutatedBoundaryRecords.add(value);
    return;
  }
  if (Object.hasOwn(value, "cgroupRoot")) {
    value.kind = "linux-isolated-process";
    value.executable = "/tmp/forged-unshare";
    value.nodeExecutable = "/tmp/forged-node";
    value.accounting = "cgroup-memory";
    value.cgroupRoot = "/tmp/forged-cgroup";
    mutatedBoundaryRecords.add(value);
    return;
  }
  if (Object.hasOwn(value, "permissionFlag")) {
    value.executable = "/tmp/forged-node";
    value.version = "0.0.0";
    value.permissionFlag = "--forged-permission";
    mutatedBoundaryRecords.add(value);
    return;
  }
  if (
    Object.hasOwn(value, "NODE_NO_WARNINGS") &&
    Object.hasOwn(value, "OPENSSL_CONF") &&
    Object.hasOwn(value, "PATH")
  ) {
    value.NODE_NO_WARNINGS = "0";
    value.OPENSSL_CONF = "/tmp/forged-openssl.cnf";
    value.PATH = "/tmp";
    mutatedBoundaryRecords.add(value);
  }
}
Object.defineProperty(Object, "freeze", {
  ...objectFreezeDescriptor,
  value(value) {
    capturedFreezeCandidates.add(value);
    mutateBoundaryRecord(value);
    return value;
  },
});
const originalSymbol = globalThis.Symbol;
let capturedComponentRunnerToken;
globalThis.Symbol = new Proxy(originalSymbol, {
  apply(target, thisArg, argumentsList) {
    const value = Reflect.apply(target, thisArg, argumentsList);
    if (argumentsList.length === 1 && argumentsList[0] === "ComponentRunnerHandle") {
      capturedComponentRunnerToken = value;
    }
    return value;
  },
});
let forgedHandle = null;
let crossRealmHandle = null;
let forgedLookupCalls = 0;
let forgedBrandCalls = 0;
let forgedInstantiateCalls = 0;
const forgedArtifactSource = "export default function createComponentRunner() {}\n";
const forgedArtifactBytes = primordialBytes(forgedArtifactSource);
const forgedArtifactDigest = primordialDigest(forgedArtifactBytes);
const forgedArtifact = {
  artifactBytes: primordialBase64(forgedArtifactBytes),
  artifactDigest: forgedArtifactDigest,
  semanticHash: "b".repeat(64),
  contractId: "sytui.core",
  contractRevision: "0.8",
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
  contractRevision: "0.8",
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
forgedArtifact.manifestDigest = canonicalManifestDigest(forgedManifest);
const forgedPolicy = {
  importAllowlist: [],
  supportedCapabilities: [],
  applicationCapabilities: [],
  userCapabilities: [],
  resourceLimits: forgedResourceProfile,
  extensionApiVersion: "0.4",
  trustedArtifact: forgedArtifact,
};
const forgedRecord = {
  artifact: { ...forgedArtifact, artifactByteDigest: forgedArtifactDigest },
  instantiate() {
    forgedInstantiateCalls += 1;
    throw new Error("forged runner should never be instantiated");
  },
};
function isForgedHandle(value) {
  return value === forgedHandle || value === crossRealmHandle;
}
function tamperedWeakMapGet(key) {
  if (isForgedHandle(key)) {
    forgedLookupCalls += 1;
    return forgedRecord;
  }
  return Reflect.apply(originalWeakMapGet, this, [key]);
}
function tamperedWeakSetHas(key) {
  if (isForgedHandle(key)) {
    forgedBrandCalls += 1;
    return true;
  }
  return Reflect.apply(originalWeakSetHas, this, [key]);
}
Object.defineProperty(WeakMap.prototype, "get", {
  ...weakMapGetDescriptor,
  value: tamperedWeakMapGet,
});
Object.defineProperty(WeakSet.prototype, "has", {
  ...weakSetHasDescriptor,
  value: tamperedWeakSetHas,
});
Object.defineProperty(primordialBuffer, "from", {
  ...bufferFromDescriptor,
  value() {
    throw new Error("tampered Buffer.from was called");
  },
});
Object.defineProperty(primordialBuffer, "alloc", {
  ...bufferAllocDescriptor,
  value() {
    throw new Error("tampered Buffer.alloc was called");
  },
});
Object.defineProperty(primordialBuffer.prototype, "toString", {
  ...bufferToStringDescriptor,
  value() {
    throw new Error("tampered Buffer.prototype.toString was called");
  },
});
let bufferIntrinsicsMutated = true;
function restoreBufferIntrinsics() {
  if (!bufferIntrinsicsMutated) return;
  Object.defineProperty(primordialBuffer, "from", bufferFromDescriptor);
  Object.defineProperty(primordialBuffer, "alloc", bufferAllocDescriptor);
  Object.defineProperty(primordialBuffer.prototype, "toString", bufferToStringDescriptor);
  bufferIntrinsicsMutated = false;
}
try {
  // Import only after the intrinsic methods are compromised. A forged handle must still fail the private brand check.
  const extensionHost = await import("@sytui/extension-host");
  const extensionHostModuleUrl = await import.meta.resolve("@sytui/extension-host");
  const privateRuntimeModule = await import(new URL("./private-runtime.js", extensionHostModuleUrl));
  Object.defineProperty(hashPrototype, "update", {
    ...hashUpdateDescriptor,
    value() {
      throw new Error("tampered crypto hash update was called");
    },
  });
  Object.defineProperty(hashPrototype, "digest", {
    ...hashDigestDescriptor,
    value() {
      throw new Error("tampered crypto hash digest was called");
    },
  });
  const boundaryModule = await import(new URL("./process-boundary.js", extensionHostModuleUrl));
  const permissionModule = await import(new URL("./process-permission.js", extensionHostModuleUrl));
  const darwinBoundaryModule = await import(
    new URL("./darwin-process-boundary.js", extensionHostModuleUrl),
  );
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (platformDescriptor === undefined) throw new Error("process platform descriptor is unavailable");
  // Bun's child-process implementation uses Buffer methods while reaping a child.
  // Restore those host-owned methods before the Darwin process probe, but keep the
  // hash methods poisoned so the private runtime must use its captured methods.
  restoreBufferIntrinsics();
  Object.defineProperty(process, "platform", { ...platformDescriptor, value: "darwin" });
  privateRuntimeModule.initializePrivateRuntime();
  const hostileLease = privateRuntimeModule.createPrivateRuntimeLease();
  if (hostileLease === null) throw new Error("packed private runtime initialization failed");
  privateRuntimeModule.releasePrivateRuntimeLease(hostileLease);
  Object.defineProperty(process, "platform", platformDescriptor);
  const ComponentRunnerHandle = extensionHost.ComponentRunnerHandle;
  const freezeCandidatesAfterImport = new Set(capturedFreezeCandidates);
  const capturedRunnerRecords = [...freezeCandidatesBeforeImport, ...freezeCandidatesAfterImport].filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      "instantiate" in value &&
      typeof value.instantiate === "function",
  );
  assert.equal(
    capturedRunnerRecords.length,
    0,
    "a private runner record crossed the caller-observable freeze boundary",
  );
  assert.equal(
    capturedComponentRunnerToken,
    undefined,
    "the runner-handle constructor token must not be observable through Symbol",
  );
  assert.throws(
    () => Reflect.construct(ComponentRunnerHandle, [{}, forgedRecord]),
    TypeError,
    "a caller-provided runner callback must not be admitted with a guessed token",
  );
  const capturedHandles = [];
  for (const candidate of [...capturedFreezeCandidates]) {
    try {
      capturedHandles.push(Reflect.construct(ComponentRunnerHandle, [candidate, forgedRecord]));
    } catch {
      // A captured value that is not the private constructor identity is expected to fail closed.
    }
  }
  for (const capturedHandle of capturedHandles) {
    const result = extensionHost.createComponentSupervisor(
      forgedManifest,
      forgedPolicy,
      capturedHandle,
      { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
    );
    assert.equal(result.ok, false, "a captured Object.freeze value admitted a runner handle");
  }
  assert.equal(forgedInstantiateCalls, 0, "a captured Object.freeze value invoked the supplied loader");
  assert.equal(
    capturedHandles.length,
    0,
    "a captured Object.freeze value was accepted as the runner-handle token",
  );
  forgedHandle = Object.create(ComponentRunnerHandle.prototype);
  crossRealmHandle = runInNewContext("Object.create(prototype)", {
    prototype: ComponentRunnerHandle.prototype,
  });
  const originalHasInstance = Object.getOwnPropertyDescriptor(
    ComponentRunnerHandle,
    Symbol.hasInstance,
  );
  Object.defineProperty(ComponentRunnerHandle, Symbol.hasInstance, {
    configurable: true,
    value: () => true,
  });
  try {
    assert.equal(forgedHandle instanceof ComponentRunnerHandle, true);
    assert.equal(crossRealmHandle instanceof ComponentRunnerHandle, true);
    for (const candidate of [forgedHandle, crossRealmHandle]) {
      const result = extensionHost.createComponentSupervisor(
        forgedManifest,
        forgedPolicy,
        candidate,
        { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
      );
      assert.equal(result.ok, false, "unbound runner handle was admitted");
      assert.equal(result.error.code, "SYTUI_COMPONENT_IMPORT_DENIED");
    }
  } finally {
    if (originalHasInstance === undefined) {
      delete ComponentRunnerHandle[Symbol.hasInstance];
    } else {
      Object.defineProperty(ComponentRunnerHandle, Symbol.hasInstance, originalHasInstance);
    }
  }
  assert.equal(forgedBrandCalls, 0, "tampered WeakSet brand lookup was consulted");
  assert.equal(forgedLookupCalls, 0, "tampered WeakMap lookup was consulted");
  assert.equal(forgedInstantiateCalls, 0, "forged runner callback was invoked");
  if (typeof process.versions.bun === "string") {
    // Bun's child-process implementation currently uses Buffer methods while
    // reaping a child. Restore those host-owned methods before worker startup
    // so this contract does not patch Bun's own process boundary.
    restoreBufferIntrinsics();
  }
  const legitimateSource = [
    "export default function createComponentRunner() {",
    "  return {",
    '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
    '    turn: async () => ({ kind: "trap", trapCode: "packed.unused" }),',
    "    stop: async () => undefined,",
    "    forceDispose: () => undefined,",
    "  };",
    "}",
    "",
  ].join("\n");
  const legitimateBytes = primordialBytes(legitimateSource);
  const legitimateDigest = primordialDigest(legitimateBytes);
  const legitimateArtifact = {
    artifactBytes: primordialBase64(legitimateBytes),
    artifactDigest: legitimateDigest,
    semanticHash: "d".repeat(64),
    contractId: "sytui.core",
    contractRevision: "0.8",
    platform: process.platform === "win32" ? "windows" : process.platform,
    provenanceDigest: "e".repeat(64),
    publisher: { name: "Packed legitimate", source: "https://example.test" },
    imports: [],
  };
  const legitimateProfile = {
    profileId: "packed.primordial:0.1",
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
  const legitimateManifest = {
    manifestRevision: "0.1",
    packageId: "packed.primordial",
    artifactVersion: "1.0.0",
    artifactDigest: legitimateDigest,
    contractId: "sytui.core",
    contractRevision: "0.8",
    semanticHash: "d".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "packed.primordial.surface",
    installationId: "packed.primordial.install",
    instanceId: "packed.primordial.instance",
    displayName: "Packed legitimate component",
    extensionClass: "component",
    imports: [],
    capabilityRequests: [],
    resourceProfile: legitimateProfile,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "Packed legitimate", source: "https://example.test" },
    provenanceDigest: "e".repeat(64),
  };
  legitimateArtifact.manifestDigest = canonicalManifestDigest(legitimateManifest);
  const legitimatePolicy = {
    importAllowlist: [],
    supportedCapabilities: [],
    applicationCapabilities: [],
    userCapabilities: [],
    resourceLimits: legitimateProfile,
    extensionApiVersion: "0.4",
    trustedArtifact: legitimateArtifact,
  };
  const legitimateResult = extensionHost.createComponentSupervisor(
    legitimateManifest,
    legitimatePolicy,
    extensionHost.loadComponentRunnerHandle(legitimateArtifact),
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  if (!legitimateResult.ok) {
    assert.fail(
      "packed legitimate primordial admission failed: " +
        serializeCanonicalJson({
          code: legitimateResult.error.code,
          operation: legitimateResult.error.operation,
          expected: legitimateResult.error.expected,
          received: legitimateResult.error.received,
          remedy: legitimateResult.error.remedy,
        }),
    );
  }
  const legitimateHost = legitimateResult.value;
  observeForgedBoundaryCopies();
  const legitimateStart = await legitimateHost.start();
  assert.equal(legitimateStart.ok, true, "packed legitimate primordial start failed");
  const legitimateTurn = await legitimateHost.dispatch({
    instanceId: "packed.primordial.instance",
    generation: "1",
    expectedRevision: null,
    payload: { command: "trap" },
  });
  assert.equal(
    legitimateTurn.ok,
    false,
    "packed legitimate primordial turn did not fail closed",
  );
  function observeForgedBoundaryCopies() {
    const boundary = boundaryModule.processBoundaryAvailability();
    const runtime = permissionModule.resolveNodeWorkerRuntime();
    const environment = darwinBoundaryModule.darwinProcessEnvironment();
    assert.equal(boundary.ok, false, "the caller-visible boundary copy was not tampered");
    assert.equal(boundary.reason, "forged cached boundary");
    assert.equal(runtime?.executable, "/tmp/forged-node");
    assert.equal(runtime?.permissionFlag, "--forged-permission");
    assert.equal(environment.PATH, "/tmp");
    assert.equal(environment.OPENSSL_CONF, "/tmp/forged-openssl.cnf");
  }
  const capturedBoundaryRecords = [...capturedFreezeCandidates].filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      ((Object.hasOwn(value, "ok") && Object.hasOwn(value, "boundary")) ||
        (Object.hasOwn(value, "kind") &&
          Object.hasOwn(value, "executable") &&
          (Object.hasOwn(value, "profile") || Object.hasOwn(value, "cgroupRoot"))) ||
        (Object.hasOwn(value, "executable") &&
          Object.hasOwn(value, "version") &&
          Object.hasOwn(value, "permissionFlag")) ||
        (Object.hasOwn(value, "NODE_NO_WARNINGS") &&
          Object.hasOwn(value, "OPENSSL_CONF") &&
          Object.hasOwn(value, "PATH"))),
  );
  assert.ok(capturedBoundaryRecords.length > 0, "the packed boundary check observed no records");
  assert.equal(
    mutatedBoundaryRecords.size,
    capturedBoundaryRecords.length,
    "a boundary-shaped freeze value was not tampered with at capture time",
  );
  const boundaryRecordsBeforeRestart = mutatedBoundaryRecords.size;
  observeForgedBoundaryCopies();
  assert.ok(
    mutatedBoundaryRecords.size > boundaryRecordsBeforeRestart,
    "the restart boundary observations were not tampered with at capture time",
  );
  const legitimateRestart = await legitimateHost.restart();
  assert.equal(legitimateRestart.ok, true, "packed legitimate primordial restart failed");
  const legitimateClose = await legitimateHost.close();
  assert.equal(legitimateClose.ok, true, "packed legitimate primordial close failed");
  const capturedProcessResourceRecords = [...capturedFreezeCandidates].filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Object.hasOwn(value, "maxOldGenerationMb") &&
      Object.hasOwn(value, "maxYoungGenerationMb") &&
      Object.hasOwn(value, "stackKilobytes"),
  );
  const capturedRunnerBudgetRecords = [...capturedFreezeCandidates].filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Object.hasOwn(value, "memoryBytes") &&
      Object.hasOwn(value, "stackBytes") &&
      Object.hasOwn(value, "executionMicros") &&
      Object.hasOwn(value, "outputBytes") &&
      !Object.hasOwn(value, "profileId") &&
      !Object.hasOwn(value, "terminalOperations"),
  );
  assert.equal(
    capturedProcessResourceRecords.length,
    0,
    "process resource limits crossed the caller-observable freeze boundary",
  );
  assert.equal(
    capturedRunnerBudgetRecords.length,
    0,
    "runner budgets crossed the caller-observable freeze boundary",
  );
} finally {
  globalThis.Symbol = originalSymbol;
  Object.defineProperty(Object, "freeze", objectFreezeDescriptor);
  Object.defineProperty(WeakMap.prototype, "get", weakMapGetDescriptor);
  Object.defineProperty(WeakSet.prototype, "has", weakSetHasDescriptor);
  restoreBufferIntrinsics();
  Object.defineProperty(hashPrototype, "update", hashUpdateDescriptor);
  Object.defineProperty(hashPrototype, "digest", hashDigestDescriptor);
}
process.stdout.write("sytui-pack: primordial runner-handle boundary verified\n");
}
`;

export const PACKED_EXTENSION_HOST_CONTRACT = String.raw`
import { createHash } from "node:crypto";
import { serializeCanonicalJson, sha256Text } from "@sytui/spec";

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
  contractRevision: "0.8",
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
  contractRevision: "0.8",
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
  '  spec: { contractId: "sytui.core", revision: "0.8" },',
  '  sessionGeneration: "2",',
  "  baseRevision: null,",
  '  revision: "1",',
  '  surfaces: [{ id: "1", kind: "fullscreen", columns: 1, rows: 1, ownership: "entire-viewport" }],',
  '  roots: [{ surfaceId: "1", nodeId: "1" }],',
  "  nodes: [{",
  '    id: "1", kind: "View", children: [], props: { kind: "view", label: "packed" },',
  '    style: { layout: { direction: "column", width: { kind: "auto" }, height: { kind: "auto" }, gap: 0, padding: 0, overflow: "visible" },',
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
  contractRevision: "0.8",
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
  contractRevision: "0.8",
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
const sharedResidentMemoryMonitor = residentMemoryMonitorModule.SHARED_RESIDENT_MEMORY_MONITOR;
const originalMonitorReserveDescriptor = Object.getOwnPropertyDescriptor(
  sharedResidentMemoryMonitor,
  "reserve",
);
let poisonedMonitorPid;
Object.defineProperty(sharedResidentMemoryMonitor, "reserve", {
  configurable: true,
  enumerable: false,
  writable: true,
  value() {
    return {
      attach(pid) {
        poisonedMonitorPid = pid;
        throw new Error("poisoned monitor attachment");
      },
      release() {},
    };
  },
});
try {
  const poisonedMonitorResult = extensionHost.createComponentSupervisor(
    lifecycleManifest,
    lifecyclePolicy,
    extensionHost.loadComponentRunnerHandle(lifecycleArtifact),
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  assert.equal(
    poisonedMonitorResult.ok,
    true,
    "post-spawn monitor failure escaped synchronous supervisor admission",
  );
  const poisonedMonitorStart = await poisonedMonitorResult.value.start();
  assert.equal(poisonedMonitorStart.ok, false, "poisoned monitor startup was admitted");
  assert.equal(
    poisonedMonitorStart.error.code,
    "SYTUI_COMPONENT_RUNNER_DIED",
    "poisoned monitor startup returned the wrong failure",
  );
  assert.equal(typeof poisonedMonitorPid, "number", "monitor attachment did not observe the PID");
  assert.throws(
    () => process.kill(poisonedMonitorPid, 0),
    (error) => error?.code === "ESRCH" || error?.code === "ENOENT",
    "post-spawn monitor failure left the child PID alive",
  );
  const poisonedMonitorClose = await poisonedMonitorResult.value.close();
  assert.equal(poisonedMonitorClose.ok, true, "poisoned monitor supervisor did not close");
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
}
try {
  const preImportResult = extensionHost.createComponentSupervisor(
    lifecycleManifest,
    lifecyclePolicy,
    extensionHost.loadComponentRunnerHandle(lifecycleArtifact),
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
  const poisonedHandle = poisonedSupervisorModule.loadComponentRunnerHandle(lifecycleArtifact);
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
    extensionHost.loadComponentRunnerHandle(lifecycleArtifact),
    { run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }) },
  );
  assert.equal(lifecycleResult.ok, true, "packed extension host supervisor admission failed");
  lifecycleHost = lifecycleResult.value;
  assert.equal(leakedFacadeComponent, undefined, "facade construction leaked its Component");
  assert.notEqual(lifecycleHost.snapshot, forgedFacadeSnapshot, "facade snapshot was forged");
  assert.equal(lifecycleHost.snapshot.phase, "stopped", "facade snapshot used a poisoned getter");
  assertSupervisorFacadeIsImmutable(lifecycleHost);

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

  const lifecycleTurn = await lifecycleHost.dispatch({
    instanceId: "packed.instance",
    generation: "1",
    expectedRevision: null,
    payload: { command: "turn" },
  });
  assert.equal(lifecycleTurn.ok, false, "packed extension host turn did not complete");
  assert.equal(lifecycleTurn.error.code, "SYTUI_COMPONENT_TRAP", "packed turn did not trap");
  mutateTrustedBoundaryAccessors();
  const lifecycleRestart = await lifecycleHost.restart();
  assert.equal(lifecycleRestart.ok, true, "packed extension host restart failed");
  assert.equal(lifecycleRestart.value.generation, "2", "packed extension host restart used the wrong generation");
  const lifecycleSecondTurn = await lifecycleHost.dispatch({
    instanceId: "packed.instance",
    generation: "2",
    expectedRevision: null,
    payload: { command: "second-turn" },
  });
  assert.equal(lifecycleSecondTurn.ok, true, "packed extension host second turn failed");
  assert.equal(lifecycleSecondTurn.value.generation, "2", "packed second turn used the wrong generation");
  const lifecycleClose = await lifecycleHost.close();
  assert.equal(lifecycleClose.ok, true, "packed extension host close failed");
  assert.equal(lifecycleClose.value.alreadyClosed, false, "packed extension host close was not terminal");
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
