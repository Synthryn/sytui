import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { affectedPlan, executePlan } from "./check-affected.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "affected-routing-"));
  const directory = join(root, "packages/example/test");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(root, "packages/example/package.json"), '{"name":"@example/test"}\n');
  writeFileSync(join(root, "packages/example/vitest.config.ts"), "export default {};\n");
  writeFileSync(join(directory, "helpers.ts"), "export const value = 1;\n");
  writeFileSync(join(directory, "bridge.ts"), 'export { value } from "./helpers.ts";\n');
  writeFileSync(
    join(directory, "direct.test.ts"),
    'import { value } from "./helpers.ts"; void value;\n',
  );
  writeFileSync(
    join(directory, "transitive.test.ts"),
    'import { value } from "./bridge.ts"; void value;\n',
  );
  writeFileSync(join(directory, "unrelated.test.ts"), "void 0;\n");
  return root;
}

void test("helper changes select direct and transitive test importers", () => {
  const root = fixture();
  try {
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, false);
    assert.deepEqual(plan.selectedTests, [
      "packages/example/test/direct.test.ts",
      "packages/example/test/transitive.test.ts",
    ]);
    assert.equal(plan.commands.filter((command) => command.kind === "vitest-test").length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("configuration and unknown paths keep the broad fallback", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "vitest.base.ts"), "export default {};\n");
    writeFileSync(join(root, "unknown.input"), "unknown\n");
    assert.equal(affectedPlan(root, ["vitest.base.ts"]).broaderQualificationRequired, true);
    assert.equal(affectedPlan(root, ["unknown.input"]).broaderQualificationRequired, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("an empty selected Node test receipt remains a failure", () => {
  const root = fixture();
  try {
    const plan = {
      root,
      preparationDurationMs: 0,
      paths: ["packages/example/test/helpers.ts"],
      broaderQualificationRequired: false,
      commands: [
        {
          command: process.execPath,
          args: [
            "--input-type=module",
            "--eval",
            'console.log("TAP version 13\\n1..0\\n# tests 0\\n# pass 0\\n# skipped 0\\n# todo 0")',
          ],
          cwd: root,
          kind: "node-test",
        },
      ],
    };
    assert.throws(() => executePlan(plan), /selected Node test receipt is empty/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
