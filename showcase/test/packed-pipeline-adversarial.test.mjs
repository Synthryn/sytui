import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { assertCleanSourceStatus, resolveNativeHostCell } from "./packed-consumer-contract.mjs";
import { sha256 } from "./packed-native-closure.mjs";

const execFileAsync = promisify(execFile);
const showcaseRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const smokePath = path.join(showcaseRoot, "test/packed-install-smoke.mjs");
const successText = /sytui: packed external consumer gate passed/u;
// A release candidate is a native aggregate, which names an unavailable required host cell itself.
const aggregateCandidate =
  JSON.parse(
    readFileSync(path.join(showcaseRoot, "../packages/sytui/dist/native/manifest.json"), "utf8"),
  ).aggregate === true;
const mutationDiagnostics = new Map([
  ["native-host-corrupt", /native provenance artifact bytes do not match attestation/u],
  ["native-host-missing", /native provenance artifact is missing:/u],
  ["native-host-extra", /native closure differs \(missing: ; extra: forged-host\.node\)/u],
  [
    "native-host-disabled",
    aggregateCandidate
      ? /native aggregate has unavailable required cells/u
      : /native host cell is unavailable/u,
  ],
  ["native-nonhost-corrupt", /native provenance artifact bytes do not match attestation/u],
  ["native-nonhost-missing", /native provenance artifact is missing:/u],
  ["native-nonhost-extra", /native closure differs \(missing: ; extra: .*\.node\)/u],
]);

void test("single-cell native host follows non-darwin build provenance", () => {
  const cells = [
    { id: "darwin-arm64", artifact: "dist/native/sytui-napi.node" },
    {
      id: "linux-x64-gnu",
      artifact: "dist/native/sytui-napi-linux-x64-gnu.node",
    },
  ];
  const records = new Map([
    [cells[0].id, { available: false }],
    [cells[1].id, { available: true }],
  ]);
  const host = resolveNativeHostCell({
    cells,
    records,
    manifest: { built: { cell: "linux-x64-gnu" } },
    provenance: { cell: "linux-x64-gnu" },
  });
  assert.equal(host.id, "linux-x64-gnu");
});

void test("dirty source refusal retains escaped porcelain status", () => {
  assert.doesNotThrow(() => assertCleanSourceStatus(""));

  for (const status of [
    " M tracked file.js\n",
    "?? untracked file.js\n",
    '?? "quoted\\npath.js"\n',
  ]) {
    assert.throws(() => assertCleanSourceStatus(status), {
      message: `packed external consumer producer must come from a clean revision: ${JSON.stringify(status)}`,
    });
  }
});

async function runSmoke(args, mutation) {
  const environment = { ...process.env };
  if (mutation === undefined) delete environment.SYTUI_TEST_PACKED_MUTATION;
  else environment.SYTUI_TEST_PACKED_MUTATION = mutation;
  // The packed check demands a clean loader environment; the runner's own must not reach it.
  delete environment.NODE_OPTIONS;
  delete environment.NODE_PATH;
  try {
    const result = await execFileAsync(process.execPath, [smokePath, "node", ...args], {
      cwd: showcaseRoot,
      env: environment,
      maxBuffer: 2_000_000,
    });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const launchDiagnostic =
      typeof error?.code === "string" ? `packed smoke launch failed (${error.code})` : "";
    const signalDiagnostic =
      typeof error?.signal === "string" ? `packed smoke terminated by ${error.signal}` : "";
    const fallbackDiagnostic =
      launchDiagnostic || signalDiagnostic || typeof error?.stderr === "string"
        ? ""
        : String(error);
    return {
      status: typeof error?.code === "number" ? error.code : null,
      stdout: typeof error?.stdout === "string" ? error.stdout : "",
      stderr: [launchDiagnostic, signalDiagnostic, fallbackDiagnostic, error?.stderr ?? ""]
        .filter(Boolean)
        .join("\n"),
    };
  }
}

function diagnostics(result) {
  return `${result.stdout}\n${result.stderr}`;
}

async function cloneFixture(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "target") continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await cloneFixture(sourcePath, destinationPath);
    } else if (entry.isSymbolicLink()) {
      await symlink(await readlink(sourcePath), destinationPath);
    } else if (entry.isFile()) {
      await link(sourcePath, destinationPath);
    }
  }
}

async function fixtureInventory(root, prefix = "") {
  const entries = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "target") continue;
    const relativePath = path.join(prefix, entry.name);
    const pathname = path.join(root, entry.name);
    if (entry.isDirectory()) {
      entries.push(...(await fixtureInventory(pathname, relativePath)));
    } else if (entry.isSymbolicLink()) {
      entries.push([relativePath, `symlink:${await readlink(pathname)}`]);
    } else if (entry.isFile()) {
      entries.push([relativePath, `file:${sha256(await readFile(pathname))}`]);
    }
  }
  return entries.toSorted(([left], [right]) => left.localeCompare(right));
}

async function preparedFixture(result) {
  const match = result.stdout.match(/^sytui: adversarial fixture ready: (.+)$/mu);
  assert.ok(match?.[1], "prepared smoke did not report its fixture directory");
  const temporaryDirectory = match[1].trim();
  const exportRoot = path.join(temporaryDirectory, "export");
  const producer = JSON.parse(
    await readFile(path.join(temporaryDirectory, "producer.json"), "utf8"),
  );
  return {
    exportRoot,
    sourceRevision: producer.sourceRevision,
    temporaryDirectory,
  };
}

async function runMutation(fixture, mutation) {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-packed-mutation-"));
  try {
    const exportRoot = path.join(temporaryDirectory, "export");
    await cloneFixture(fixture.exportRoot, exportRoot);
    return await runSmoke(["--verify-prepared", exportRoot, fixture.sourceRevision], mutation);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

void test("packed pipeline rejects native mutations after one positive gate", async () => {
  let fixture;
  try {
    const clean = await runSmoke(["--adversarial-prepare"]);
    assert.equal(clean.status, 0, diagnostics(clean));
    assert.match(clean.stdout, successText);
    fixture = await preparedFixture(clean);
    const baselineInventory = await fixtureInventory(fixture.exportRoot);

    // Each mutation verifies its own hard-linked clone of the fixture, so they run side by side.
    await Promise.all(
      [
        "native-host-corrupt",
        "native-host-missing",
        "native-host-extra",
        "native-host-disabled",
        "native-nonhost-corrupt",
        "native-nonhost-missing",
        "native-nonhost-extra",
      ].map(async (mutation) => {
        const result = await runMutation(fixture, mutation);
        assert.notEqual(result.status, 0, mutation);
        assert.doesNotMatch(diagnostics(result), successText, mutation);
        assert.match(diagnostics(result), mutationDiagnostics.get(mutation), mutation);
      }),
    );
    assert.deepEqual(await fixtureInventory(fixture.exportRoot), baselineInventory);
  } finally {
    if (fixture !== undefined) {
      await rm(fixture.temporaryDirectory, { recursive: true, force: true });
    }
  }
});
