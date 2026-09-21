import { describe, expect, it } from "vitest";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE,
  LARGE_LIST_FIXTURE_REVISION,
  LARGE_LIST_POINTER_JUMP,
  largeListControlOperations,
  runLargeListControlAdapter,
  validateLargeListFixture,
} from "./support/list-control-fixture.ts";
import { runListControlProcess } from "./support/list-control-process.ts";

describe("list control contract", () => {
  it("keeps the bounded fixture and operation sequence stable", () => {
    validateLargeListFixture(LARGE_LIST_FIXTURE);
    const operations = largeListControlOperations();

    expect(LARGE_LIST_CONTROL_INTERFACE_REVISION).toBe("0.3");
    expect(LARGE_LIST_FIXTURE_REVISION).toBe("0.1");
    expect(operations).toHaveLength(40 + 180 + 1 + 6);
    expect(operations.at(-7)).toEqual({ index: LARGE_LIST_POINTER_JUMP, kind: "pointer-jump" });
    expect(operations.filter((operation) => operation.kind === "resize")).toHaveLength(6);
    expect(LARGE_LIST_FIXTURE.resizeStorm.map((viewport) => viewport.columns)).toContain(20);
  });

  it.each([
    ["null fixture", null],
    ["missing logical row count", { fixtureRevision: LARGE_LIST_FIXTURE_REVISION }],
    ["malformed initial viewport", { ...LARGE_LIST_FIXTURE, initialViewport: "invalid" }],
  ] as const)("rejects a %s during fixture narrowing", (_label, fixture) => {
    expect(() => validateLargeListFixture(fixture)).toThrow("large-list");
  });

  it("rejects an adapter that does not return the protocol checkpoints", async () => {
    await expect(
      runLargeListControlAdapter({
        boundary: "native-frame",
        controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
        fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
        name: "empty-control",
        run: () => [],
      }),
    ).rejects.toThrow("exactly");
  });

  it("rejects a stale result identity from an external control", async () => {
    const script =
      "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({kind:'list-control-result', protocolRevision:'0.1', requestId:'stale', fixtureDigest:'', operationsDigest:'', fixture:{}})));";

    await expect(
      runListControlProcess({
        controlArguments: ["-e", script],
        controlExecutable: process.execPath,
        fixture: LARGE_LIST_FIXTURE,
        operations: largeListControlOperations(),
      }),
    ).rejects.toThrow("request identity does not match its invocation");
  });

  it("rejects a malformed fixture returned by an external control", async () => {
    const script =
      "let input=''; process.stdin.on('data', chunk => input += chunk); process.stdin.on('end', () => { const request = JSON.parse(input); process.stdout.write(JSON.stringify({ ...request, kind: 'list-control-result', fixture: { ...request.fixture, logicalRows: 'invalid' }, frames: [] })); });";

    await expect(
      runListControlProcess({
        controlArguments: ["-e", script],
        controlExecutable: process.execPath,
        fixture: LARGE_LIST_FIXTURE,
        operations: largeListControlOperations(),
      }),
    ).rejects.toThrow("large-list fixture.logicalRows must be a safe integer");
  });
});
