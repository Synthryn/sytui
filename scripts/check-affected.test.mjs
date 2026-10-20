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

void test("cross-package helper importers are selected", () => {
  const root = fixture();
  try {
    const directory = join(root, "packages/consumer/test");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(root, "packages/consumer/package.json"), '{"name":"@example/consumer"}\n');
    writeFileSync(join(root, "packages/consumer/vitest.config.ts"), "export default {};\n");
    writeFileSync(
      join(directory, "cross-package.test.ts"),
      'import { value } from "../../example/test/helpers.ts"; void value;\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, false);
    assert.ok(plan.selectedTests.includes("packages/consumer/test/cross-package.test.ts"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("unresolvable relative helper imports require broad qualification", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/test/direct.test.ts"),
      'import { value } from "./helpers.js"; import "./missing.js"; void value;\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.match(plan.reasons.join("\n"), /unresolved relative import/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Node test helper importers remain unrepresented and broad", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/test/helper-node.test.mjs"),
      'import "./helpers.ts";\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.match(plan.reasons.join("\n"), /helper-node\.test\.mjs/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Vitest setup helpers require broad package-wide qualification", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/vitest.config.ts"),
      'export default { test: { setupFiles: ["./test/helpers.ts"] } };\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.deepEqual(plan.selectedTests, [
      "packages/example/test/direct.test.ts",
      "packages/example/test/transitive.test.ts",
      "packages/example/test/unrelated.test.ts",
    ]);
    assert.match(plan.reasons.join("\n"), /setupFiles/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("helpers imported by Vitest setup files require package-wide qualification", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/test/setup.ts"),
      'import { value } from "./helpers.ts"; void value;\n',
    );
    writeFileSync(
      join(root, "packages/example/vitest.config.ts"),
      'export default { test: { setupFiles: ["./test/setup.ts"] } };\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.deepEqual(plan.selectedTests, [
      "packages/example/test/direct.test.ts",
      "packages/example/test/transitive.test.ts",
      "packages/example/test/unrelated.test.ts",
    ]);
    assert.match(plan.reasons.join("\n"), /setupFiles/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("computed imports in scanned package files require broad qualification", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/test/dynamic.test.ts"),
      'const name = "helpers"; void import(`./${name}.ts`);\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.match(plan.reasons.join("\n"), /computed import/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("variable dynamic imports require broad qualification", () => {
  const root = fixture();
  try {
    writeFileSync(
      join(root, "packages/example/test/dynamic.test.ts"),
      'const p = "./helpers.ts"; void import(p);\n',
    );
    const plan = affectedPlan(root, ["packages/example/test/helpers.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.match(plan.reasons.join("\n"), /computed import/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("helpers without importers require broad qualification", () => {
  const root = fixture();
  try {
    writeFileSync(join(root, "packages/example/test/orphan.ts"), "export const orphan = 1;\n");
    const plan = affectedPlan(root, ["packages/example/test/orphan.ts"]);
    assert.equal(plan.broaderQualificationRequired, true);
    assert.match(plan.reasons.join("\n"), /No tests import the changed helper/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("a Vitest receipt missing a selected file remains a failure", () => {
  const root = fixture();
  try {
    const selectedFiles = [
      join(root, "packages/example/test/direct.test.ts"),
      join(root, "packages/example/test/transitive.test.ts"),
    ];
    const receipt = {
      success: true,
      numTotalTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      numFailedTests: 0,
      testResults: [
        {
          name: selectedFiles[0],
          assertionResults: [{ status: "passed" }],
        },
      ],
    };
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
            `console.log(${JSON.stringify(JSON.stringify(receipt))})`,
          ],
          cwd: root,
          kind: "vitest-test",
          selectedFiles,
        },
      ],
    };
    assert.throws(() => executePlan(plan), /unexpected executed file/u);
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
