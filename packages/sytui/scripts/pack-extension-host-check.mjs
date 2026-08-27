const FORBIDDEN_EXTENSION_HOST_ENTRYPOINTS = Object.freeze([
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
const supervisorModule = await import(
  pathToFileURL(join(extensionHostRoot, "dist/supervisor.js")).href,
);
for (const name of ["createComponentRunnerHandleForTest", "createComponentSupervisorForTest"]) {
  assert.equal(
    Object.hasOwn(supervisorModule, name),
    false,
    "test-only extension host entrypoint leaked from a packed module",
  );
}
assert.equal(
  Object.keys(supervisorModule).some((name) => name.endsWith("ForTest")),
  false,
  "test-only extension host export leaked from a packed module",
);
process.stdout.write("sytui-pack: extension host production entrypoints verified\n");
`;
