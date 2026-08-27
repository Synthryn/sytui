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

export const PACKED_EXTENSION_HOST_CONTRACT = String.raw`
import { createHash } from "node:crypto";

const extensionHost = await import("@sytui/extension-host");
assert.equal(typeof extensionHost.createComponentSupervisor, "function", "missing supervisor export");
assert.equal(typeof extensionHost.loadComponentRunnerHandle, "function", "missing artifact loader export");
assert.equal(
  Object.keys(extensionHost).some((name) => name.endsWith("ForTest")),
  false,
  "test-only extension host entrypoint leaked from the public package",
);
const extensionHostPackageJson = await import.meta.resolve("@sytui/extension-host/package.json");
const extensionHostRoot = dirname(fileURLToPath(extensionHostPackageJson));
await assert.rejects(
  import("@sytui/extension-host/dist/supervisor.js"),
  (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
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
  memoryBytes: 4096,
  stackBytes: 1024,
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
process.stdout.write("sytui-pack: extension host production entrypoints verified\n");
`;
