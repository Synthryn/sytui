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
process.stdout.write("sytui-pack: extension host production entrypoints verified\n");
`;
