import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  derive,
  generate,
  assertTailwindPropertyOrderContract,
  renderNativeOrder,
  runtimeEntries,
  NATIVE_ORDER_PATH,
  ROOT,
  SOURCE,
  validate,
} from "./generate-tailwind-property-order.mjs";

const ARTIFACT_PATH = new URL("../../spec/tailwind-property-order.json", import.meta.url);
const artifact = JSON.parse(readFileSync(ARTIFACT_PATH, "utf8"));

function rank(root, pattern = true) {
  const entry = artifact.entries.find(
    (candidate) => candidate.root === root && candidate.pattern === pattern,
  );
  assert.ok(entry, `missing ${pattern ? "pattern" : "exact"} root ${root}`);
  return entry.index;
}

void test("the committed artifact is bound to the pinned v4.3 utility source", () => {
  const result = validate(artifact);
  assertTailwindPropertyOrderContract(ROOT);
  assert.equal(result.registrations, artifact.entries.length);
  assert.equal(artifact.contractId, "sytui.tailwind.property-order");
  assert.equal(artifact.revision, "0.2");
  assert.equal(artifact.sources[0].id, SOURCE.id);
  assert.equal(artifact.sources[0].version, "4.3.0");
  assert.equal(artifact.sources[0].hashAlgorithm, "sha256");
  const runtime = runtimeEntries(artifact);
  const unsupported = new Set(
    artifact.unsupportedEntries.map(
      ({ root, token }) => `${token.endsWith("-*") ? "pattern" : "exact"}:${root}`,
    ),
  );
  assert.equal(
    runtime.some((entry) =>
      unsupported.has(`${entry.pattern ? "pattern" : "exact"}:${entry.root}`),
    ),
    false,
  );
  assert.equal(
    readFileSync(join(ROOT, NATIVE_ORDER_PATH), "utf8"),
    renderNativeOrder(artifact),
    "native order table must be regenerated with the spec artifact",
  );
  assert.deepEqual(artifact.aliases, {
    fg: "text",
    width: "w",
    height: "h",
    "min-width": "min-w",
    "max-width": "max-w",
    "min-height": "min-h",
    "max-height": "max-h",
  });
  assert.match(artifact.sources[0].sha256, /^[a-f0-9]{64}$/u);
  assert.ok(rank("p") < rank("px"), "padding source order must precede axis aliases");
  assert.ok(rank("w") < rank("h"), "width source order must precede height source order");
  assert.ok(rank("relative", false) < rank("flex", false));
  assert.ok(rank("rounded") < rank("border"));
  const roots = artifact.entries.map(({ root }) => root);
  assert.notDeepEqual(
    roots,
    roots.toSorted((left, right) => left.localeCompare(right)),
    "source order must not be an alphabetic inventory",
  );
});

void test("margin spacing registrations are unsupported while padding stays supported", () => {
  const source = `
function createUtilities() {
  /**
   * Utility matchers
   */
  staticUtility("m-auto", [["margin", "auto"]])
  spacingUtility("m", [], (value) => [decl("margin", value)], { supportsNegative: true })
  spacingUtility("p", [], (value) => [decl("padding", value)])
  return utilities
}
`;
  const derived = derive(source);
  const support = (root, pattern) =>
    derived.entries.find((entry) => entry.root === root && entry.pattern === pattern)?.support;

  assert.equal(support("m-auto", false), "unsupported");
  assert.equal(support("-m-px", false), "unsupported");
  assert.equal(support("m-px", false), "unsupported");
  assert.equal(support("-m", true), "unsupported");
  assert.equal(support("m", true), "unsupported");
  assert.equal(support("p-px", false), "supported");
  assert.equal(support("p", true), "supported");
  assert.deepEqual(
    derived.unsupportedEntries.map(({ root, token }) => `${root}:${token}`),
    ["m-auto:m-auto", "-m-px:-m-px", "m-px:m-px", "-m:-m-*", "m:m-*"],
  );
});

void test("generator expands registration loops and retains duplicate roots", () => {
  const source = `
function createUtilities() {
  /**
   * Utility matchers
   */
  staticUtility("first", [["padding", "0"]])
  for (let [name, property] of [["p", "padding"], ["px", "padding-inline"]]) {
    spacingUtility(name, [], (value) => [decl(property, value)], { supportsNegative: true })
  }
  utilities.functional("duplicate", () => [decl("width", "1px")])
  utilities.functional("duplicate", () => [decl("width", "2px")])
  utilities.functional("unknown", () => [decl(dynamicProperty, "1px")])
  return utilities
}
`;
  const derived = derive(source);
  assert.ok(derived.entries.some(({ root }) => root === "p"));
  assert.ok(derived.entries.some(({ root }) => root === "px"));
  assert.ok(derived.entries.some(({ root }) => root === "-p"));
  assert.ok(derived.entries.some(({ root }) => root === "-px"));
  assert.deepEqual(derived.duplicateRoots, [
    { root: "duplicate", pattern: true, firstIndex: 10, duplicateIndices: [11] },
  ]);
  assert.ok(derived.unsupportedEntries.some(({ root }) => root === "unknown"));
});

void test("validator rejects source, sequence, and digest drift", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-property-order-"));
  const sourcePath = join(root, "utilities.ts");
  try {
    const sourceBytes = readFileSync(new URL(`../../${SOURCE.snapshotPath}`, import.meta.url));
    writeFileSync(sourcePath, sourceBytes);
    const generated = generate({ source: sourcePath, date: "2026-09-07" });
    validate(generated, { source: sourcePath, date: "2026-09-07" });

    const digestMutated = structuredClone(generated);
    digestMutated.digest = "0".repeat(64);
    assert.throws(() => validate(digestMutated, { source: sourcePath }), /digest is stale/u);

    const sequenceMutated = structuredClone(generated);
    sequenceMutated.entries[0].root = "mutated";
    assert.throws(
      () => validate(sequenceMutated, { source: sourcePath }),
      /entries differs from pinned source/u,
    );

    const sourceMutated = Buffer.concat([sourceBytes, Buffer.from("\n")]);
    writeFileSync(sourcePath, sourceMutated);
    assert.throws(
      () => validate(generated, { source: sourcePath }),
      /source hash differs from pinned source/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("runtime selection fails closed when an executable root is marked unsupported", () => {
  const mutated = structuredClone(artifact);
  mutated.unsupportedEntries.push({
    index: 1_000_000,
    root: "p",
    token: "p-*",
    reason: "fixture",
  });
  assert.throws(() => runtimeEntries(mutated), /intersects unsupported entries/u);
});

void test("artifact source digest is reproducible with sha256", () => {
  const source = readFileSync(new URL(`../../${SOURCE.snapshotPath}`, import.meta.url));
  assert.equal(artifact.sources[0].sha256, createHash("sha256").update(source).digest("hex"));
});
