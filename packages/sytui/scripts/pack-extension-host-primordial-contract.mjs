export const PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT = String.raw`
{
const { createHash: createPrimordialHash } = await import("node:crypto");
const { Buffer: primordialBuffer } = await import("node:buffer");
const { lstatSync: primordialLstatSync } = await import("node:fs");
const { runInNewContext } = await import("node:vm");
const { serializeCanonicalJson, SYTUI_CORE_REVISION } = await import("@sytui/spec");
const expectedPrivateRuntimeRoot = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
if (
  process.env.NODE_ENV !== "test" ||
  typeof expectedPrivateRuntimeRoot !== "string" ||
  expectedPrivateRuntimeRoot.length === 0
) {
  throw new Error("packed extension host requires its test-owned private runtime root");
}
const privateRuntimeRootEntry = primordialLstatSync(expectedPrivateRuntimeRoot);
if (
  !privateRuntimeRootEntry.isDirectory() ||
  privateRuntimeRootEntry.isSymbolicLink() ||
  (privateRuntimeRootEntry.mode & 0o7777) !== 0o700
) {
  throw new Error("packed extension host test runtime root is not private");
}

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
function trustedRunnerHandle(loader, artifact) {
  const result = loader(artifact);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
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
let promiseRaceDescriptor;
let promiseRaceMutated = false;
function restorePromiseRace() {
  if (!promiseRaceMutated || promiseRaceDescriptor === undefined) return;
  Object.defineProperty(Promise, "race", promiseRaceDescriptor);
  promiseRaceMutated = false;
}
try {
  // Import only after the intrinsic methods are compromised. A forged handle must still fail the private brand check.
  const extensionHost = await import("@sytui/extension-host");
  const extensionHostModuleUrl = await import.meta.resolve("@sytui/extension-host");
  const privateRuntimeModule = await import(new URL("./private-runtime.js", extensionHostModuleUrl));
  const privateRuntimeSharedModule = await import(
    new URL("./private-runtime-shared.js", extensionHostModuleUrl),
  );
  if (privateRuntimeSharedModule.PRIVATE_RUNTIME_ROOT !== expectedPrivateRuntimeRoot) {
    throw new Error("packed extension host resolved a different private runtime root");
  }
  promiseRaceDescriptor = Object.getOwnPropertyDescriptor(Promise, "race");
  if (promiseRaceDescriptor === undefined || typeof promiseRaceDescriptor.value !== "function") {
    throw new Error("Promise.race descriptor is unavailable");
  }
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
  // Bun's child-process implementation uses Buffer methods while reaping a child.
  // Restore those host-owned methods before the process probe, but keep the
  // hash methods poisoned so macOS must use its captured methods.
  restoreBufferIntrinsics();
  privateRuntimeModule.initializePrivateRuntime();
  const hostileLease = privateRuntimeModule.createPrivateRuntimeLease();
  if (hostileLease === null) throw new Error("packed private runtime initialization failed");
  privateRuntimeModule.releasePrivateRuntimeLease(hostileLease);
  const privateRuntimeProcessModule = await import(
    new URL("./private-runtime-process.js", extensionHostModuleUrl),
  );
  assert.match(
    privateRuntimeProcessModule.privateRuntimeProcessStartToken(process.pid),
    process.platform === "darwin" ? /^[a-f0-9]{64}$/u : /^[0-9]+$/u,
  );
  // Exercise the Darwin hashing branch with the hash methods still poisoned. Only
  // this token operation sees the substituted platform; no native binding is selected.
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { ...realPlatform, value: "darwin" });
    assert.match(
      privateRuntimeProcessModule.privateRuntimeProcessStartToken(process.pid),
      /^[a-f0-9]{64}$/u,
    );
  } finally {
    Object.defineProperty(process, "platform", realPlatform);
  }
  const ComponentRunnerHandle = extensionHost.ComponentRunnerHandle;
  const freezeCandidatesAfterImport = new Set(capturedFreezeCandidates);
  const capturedRunnerRecords = [...freezeCandidatesBeforeImport, ...freezeCandidatesAfterImport].filter(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      "artifact" in value &&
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
    '    start: async () => {',
    '      await import("sytui:diagnostics/write");',
    '      return { kind: "ready", memoryBytes: 1, imports: ["sytui:diagnostics/write"] };',
    "    },",
    '    turn: async () => ({ kind: "trap", trapCode: "example.turn" }),',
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
    contractRevision: SYTUI_CORE_REVISION,
    platform: process.platform === "win32" ? "windows" : process.platform,
    provenanceDigest: "e".repeat(64),
    publisher: { name: "Packed legitimate", source: "https://example.test" },
    imports: ["sytui:diagnostics/write"],
  };
  const legitimateProfile = {
    profileId: "packed.primordial:0.1",
    revision: "0.1",
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 1024 * 1024,
    // Real worker spawn and private-runtime materialisation are wall-clock bound; this probe
    // asserts the primordial boundary, not startup latency, so it must survive a loaded gate.
    executionMicros: 5_000_000,
    hostCallMicros: 5_000_000,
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
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: "d".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "packed.primordial.surface",
    installationId: "packed.primordial.install",
    instanceId: "packed.primordial.instance",
    displayName: "Packed legitimate component",
    extensionClass: "component",
    imports: ["sytui:diagnostics/write"],
    capabilityRequests: [{ capability: "diagnostics.structured", required: true, scope: "instance" }],
    resourceProfile: legitimateProfile,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "Packed legitimate", source: "https://example.test" },
    provenanceDigest: "e".repeat(64),
  };
  legitimateArtifact.manifestDigest = canonicalManifestDigest(legitimateManifest);
  const legitimatePolicy = {
    importAllowlist: [{ importId: "sytui:diagnostics/write", capability: "diagnostics.structured" }],
    supportedCapabilities: ["diagnostics.structured"],
    applicationCapabilities: ["diagnostics.structured"],
    userCapabilities: ["diagnostics.structured"],
    resourceLimits: legitimateProfile,
    extensionApiVersion: "0.4",
    trustedArtifact: legitimateArtifact,
  };
  Object.defineProperty(Promise, "race", {
    ...promiseRaceDescriptor,
    value() {
      throw new Error("tampered Promise.race was called");
    },
  });
  promiseRaceMutated = true;
  const legitimateResult = extensionHost.createComponentSupervisor(
    legitimateManifest,
    legitimatePolicy,
    trustedRunnerHandle(extensionHost.loadComponentRunnerHandle, legitimateArtifact),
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
  assert.equal(
    legitimateStart.ok,
    true,
    legitimateStart.ok
      ? "packed legitimate primordial start unexpectedly succeeded"
      : "packed legitimate primordial start failed: " +
        serializeCanonicalJson({
          code: legitimateStart.error.code,
          operation: legitimateStart.error.operation,
          expected: legitimateStart.error.expected,
          received: legitimateStart.error.received,
          remedy: legitimateStart.error.remedy,
        }),
  );
  const legitimateTurn = await legitimateHost.dispatch(
    serializeCanonicalJson({
      instanceId: "packed.primordial.instance",
      generation: "1",
      expectedRevision: null,
      payload: { command: "trap" },
    }),
  );
  assert.equal(legitimateTurn.ok, false, "packed legitimate primordial turn did not fail closed");
  assert.equal(legitimateTurn.error.code, "SYTUI_COMPONENT_TRAP");
  assert.equal(legitimateHost.snapshot.phase, "failed");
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
  assert.equal(
    legitimateRestart.ok,
    true,
    legitimateRestart.ok
      ? "packed legitimate primordial restart unexpectedly succeeded"
      : "packed legitimate primordial restart failed: " +
        serializeCanonicalJson({
          code: legitimateRestart.error.code,
          operation: legitimateRestart.error.operation,
          expected: legitimateRestart.error.expected,
          received: legitimateRestart.error.received,
          remedy: legitimateRestart.error.remedy,
        }),
  );
  const legitimateClose = await legitimateHost.close();
  assert.equal(legitimateClose.ok, true, "packed legitimate primordial close failed");
  restorePromiseRace();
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
  restorePromiseRace();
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
