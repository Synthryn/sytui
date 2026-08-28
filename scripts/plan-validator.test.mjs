import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertPlan,
  parsePlan,
  RELEASE_TASK_IDS,
  validatePlan,
  VALID_STATUSES,
} from "./plan-validator.mjs";

const MODULE_PATH = resolve(import.meta.dirname, "plan-validator.mjs");

function task(id, status = "Pending", dependencies = []) {
  const dependencyText = dependencies.length === 0 ? "None" : dependencies.join(", ");
  return `### [${id}] Fixture task\n\n- **Status:** ${status}\n- **Depends on:** ${dependencyText}\n`;
}

function fixturePlan(tasks, suffix = "") {
  return `${tasks.join("\n")}\n${suffix}`;
}

void test("validates a dependency graph and exposes immutable task records", () => {
  const source = fixturePlan([
    task("TASK-001", "Complete"),
    task("TASK-002", "Complete", ["TASK-001"]),
    task("TASK-003", "In Progress", ["TASK-002"]),
  ]);
  const result = validatePlan(source);
  assert.deepEqual(result.taskIds, ["TASK-001", "TASK-002", "TASK-003"]);
  assert.deepEqual(result.tasks[1]?.dependencies, ["TASK-001"]);
  assert.deepEqual(VALID_STATUSES, ["Pending", "In Progress", "Blocked", "Complete"]);
  assert.equal(Object.isFrozen(result.tasks), true);
});

void test("rejects a complete task whose dependency is incomplete", () => {
  assert.throws(
    () =>
      validatePlan(
        fixturePlan([task("TASK-001", "Blocked"), task("TASK-002", "Complete", ["TASK-001"])]),
      ),
    /plan task TASK-002 is Complete but dependency TASK-001 is Blocked/u,
  );
});

void test("rejects missing and duplicate task identifiers", () => {
  assert.throws(
    () => validatePlan(fixturePlan([task("TASK-001", "Pending", ["TASK-404"])])),
    /plan task TASK-001 depends on missing task TASK-404/u,
  );
  assert.throws(
    () => validatePlan(fixturePlan([task("TASK-001"), task("TASK-001")])),
    /plan task TASK-001 is duplicated/u,
  );
});

void test("rejects malformed statuses and dependency declarations", () => {
  assert.throws(
    () => validatePlan(fixturePlan([task("TASK-001", "Done")])),
    /plan task TASK-001 has invalid status: Done/u,
  );
  assert.throws(
    () => validatePlan(fixturePlan([task("TASK-001", "Pending", ["TASK-002 TASK-003"])])),
    /plan task TASK-001 has invalid dependencies/u,
  );
});

void test("rejects dependency cycles with a terse path", () => {
  assert.throws(
    () =>
      validatePlan(
        fixturePlan([
          task("TASK-001", "Pending", ["TASK-002"]),
          task("TASK-002", "Pending", ["TASK-003"]),
          task("TASK-003", "Pending", ["TASK-001"]),
        ]),
      ),
    /plan dependency cycle: TASK-001 -> TASK-002 -> TASK-003 -> TASK-001/u,
  );
});

void test("requires the release task set only for the release-file entry point", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), fixturePlan([task("TASK-001", "Complete")]));
    assert.throws(() => assertPlan(fixture), /plan task TASK-002 is missing/u);
    assert.equal(RELEASE_TASK_IDS.length, 169);
    const result = assertPlan(fixture, { requiredTaskIds: ["TASK-001"] });
    assert.equal(result.tasks.length, 1);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects final closure before every earlier parsed task is complete", () => {
  assert.throws(
    () =>
      validatePlan(
        fixturePlan([
          task("TASK-001", "Complete"),
          task("TASK-002", "Pending"),
          task("TASK-169", "Complete", ["TASK-001"]),
        ]),
      ),
    /plan TASK-169 is Complete before TASK-002 is Complete/u,
  );
});

void test("rejects unresolved finding dispositions and accepts final dispositions", () => {
  const unresolved = fixturePlan(
    [task("TASK-001")],
    "| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Accepted |\n",
  );
  assert.throws(() => validatePlan(unresolved), /plan finding AUDIT-1 has unresolved disposition/u);

  const resolved = fixturePlan(
    [task("TASK-001")],
    "| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Rejected with evidence |\n",
  );
  assert.doesNotThrow(() => validatePlan(resolved));

  const negated = fixturePlan(
    [task("TASK-001")],
    "| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Not implemented |\n",
  );
  assert.throws(() => validatePlan(negated), /plan finding AUDIT-1 has unresolved disposition/u);

  const notApplicable = fixturePlan(
    [task("TASK-001")],
    "| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Not applicable |\n",
  );
  assert.doesNotThrow(() => validatePlan(notApplicable));
});

void test("rejects unresolved structured finding records", () => {
  const source = fixturePlan(
    [task("TASK-001")],
    "## Audit\n\n- **ID:** AUDIT-2\n- **Disposition:** In Progress\n",
  );
  assert.throws(() => validatePlan(source), /plan finding AUDIT-2 has unresolved disposition/u);
});

void test("CLI reports one-line validation errors without a stack", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-cli-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), fixturePlan([task("TASK-001", "Unknown")]));
    const result = spawnSync(process.execPath, [MODULE_PATH, fixture], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^plan: plan task TASK-001 has invalid status: Unknown\n$/u);
    assert.equal(result.stderr.includes(" at "), false);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("parses task headings without treating ordinary headings as tasks", () => {
  const source = `## Notes\n\n\`\`\`markdown\n### [TASK-999] Not a task\n- **Status:** Unknown\n\`\`\`\n\n${task("TASK-001")}\n## End\n`;
  assert.equal(parsePlan(source).length, 1);
});

void test("ignores fenced task fields and rejects an unclosed fence", () => {
  const source = `${task("TASK-001")}\n\`\`\`text\n- **Status:** Unknown\n- **Depends on:** TASK-404\nemoji: 🧪\n\`\`\`\n`;
  assert.doesNotThrow(() => validatePlan(source));
  assert.throws(
    () => parsePlan(`${task("TASK-001")}\n\`\`\`text\n`),
    /plan contains an unclosed code fence/u,
  );
});

void test("ignores reviewer format examples inside fenced blocks", () => {
  const source = fixturePlan(
    [task("TASK-001")],
    "```text\nID:\nDisposition: Pending\n\n| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Accepted |\n```\n",
  );
  assert.doesNotThrow(() => validatePlan(source));
});

void test("requires every task to be complete once the final task closes the plan", () => {
  assert.throws(
    () =>
      validatePlan(
        fixturePlan([
          task("TASK-001", "Complete"),
          task("TASK-169", "Complete", ["TASK-001"]),
          task("TASK-170", "Pending"),
        ]),
      ),
    /plan TASK-169 is Complete while TASK-170 is Pending/u,
  );
});
