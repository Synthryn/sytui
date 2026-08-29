import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertPlan,
  CANONICAL_FINDING_ROWS,
  CANONICAL_TASK_IDS,
  parsePlan,
  RELEASE_TASK_IDS,
  TERMINAL_DISPOSITIONS,
  validatePlan,
  VALID_STATUSES,
} from "./plan-validator.mjs";
import { markdownLineRecords, normalizeMarkdownInline } from "./plan-validator-markdown.mjs";
import { HTML_TYPE_6_TAGS } from "./plan-validator-markdown-data.mjs";
import {
  MAX_CONTAINER_NESTING,
  MAX_INLINE_NESTING,
  MAX_PLAN_LINES,
  MAX_PLAN_FILE_BYTES,
  MAX_PLAN_LINE_LENGTH,
  MAX_PLAN_TASKS,
} from "./plan-validator-bounds.mjs";

const MODULE_PATH = resolve(import.meta.dirname, "plan-validator.mjs");
const ROOT = resolve(import.meta.dirname, "..");

function task(id, status = "Pending", dependencies = []) {
  const dependencyText = dependencies.length === 0 ? "None" : dependencies.join(", ");
  return `### [${id}] Fixture task\n\n- **Status:** ${status}\n- **Depends on:** ${dependencyText}\n- **Owner:** fixture\n`;
}

function fixturePlan(tasks, suffix = "") {
  return `${tasks.join("\n")}\n${suffix}`;
}

function canonicalDispositionTable() {
  return [
    "| Findings | Final disposition | Owning tasks |",
    "| --- | --- | --- |",
    ...CANONICAL_FINDING_ROWS.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function releasePlan(overrides = new Map()) {
  const tasks = CANONICAL_TASK_IDS.map((id) => {
    const taskStatus = overrides.get(id) ?? "Complete";
    return task(id, taskStatus);
  });
  return fixturePlan(tasks, canonicalDispositionTable());
}

function nestedInline(value, wrapper, depth = 12) {
  let nested = value;
  for (let index = 0; index < depth; index += 1) nested = wrapper(nested);
  return nested;
}

const MARKDOWN_LINE_ENDINGS = Object.freeze(["\n", "\r\n", "\r"]);
const HIDDEN_DECLARATION_ERROR_PATTERN =
  /hidden|masked|document root|structural census|canonical|unsupported raw HTML|ambiguous malformed|unclosed HTML comment/u;
const SAME_LINE_TYPE6_DECLARATIONS = Object.freeze([
  "- **Owner:** other",
  "- **Status:** Blocked",
  "- **Depends on:** TASK-999",
  "### [TASK-001] Hidden task heading",
  "| Findings | Final disposition | Owning tasks |",
  `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`,
]);

function assertPlanRejects(
  source,
  payload,
  mode = "release",
  pattern = HIDDEN_DECLARATION_ERROR_PATTERN,
) {
  assert.throws(() => validatePlan(`${source}\n${payload}`, { mode }), pattern);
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

void test("requires the canonical task set only in explicit release mode", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), fixturePlan([task("TASK-001", "Complete")]));
    assert.throws(() => assertPlan(fixture, { mode: "release" }), /plan task TASK-002 is missing/u);
    assert.equal(RELEASE_TASK_IDS.length, 188);
    assert.equal(RELEASE_TASK_IDS.at(-1), "TASK-169");
    assert.equal(RELEASE_TASK_IDS.includes("TASK-059A"), true);
    assert.equal(RELEASE_TASK_IDS.includes("TASK-143G"), true);
    assert.equal(RELEASE_TASK_IDS.includes("TASK-150F"), true);
    assert.equal(RELEASE_TASK_IDS.includes("TASK-158B"), true);
    const result = assertPlan(fixture, { mode: "progress", requiredTaskIds: ["TASK-001"] });
    assert.equal(result.tasks.length, 1);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("accepts the complete canonical release plan and rejects missing or extra task ids", () => {
  assert.doesNotThrow(() => validatePlan(releasePlan(), { mode: "release" }));

  const missing = releasePlan().replace(/### \[TASK-059A\][\s\S]*?(?=### \[TASK-059B\])/u, "");
  assert.throws(
    () => validatePlan(missing, { mode: "release" }),
    /plan task TASK-059A is missing/u,
  );

  const extra = `${releasePlan()}\n### [TASK-170] Extra task\n\n- **Status:** Complete\n- **Depends on:** None\n- **Owner:** fixture\n`;
  assert.throws(
    () => validatePlan(extra, { mode: "release" }),
    /plan task TASK-170 is not in the canonical inventory/u,
  );

  const indentedExtra = `${releasePlan()}\n   ### [TASK-170] Indented extra\n\n   - **Status:** Complete\n   - **Depends on:** None\n   - **Owner:** fixture\n`;
  assert.throws(
    () => validatePlan(indentedExtra, { mode: "release" }),
    /plan task TASK-170 is not in the canonical inventory/u,
  );
});

void test("requires every canonical release task, including TASK-169, to be Complete", () => {
  const incomplete = releasePlan(new Map([["TASK-169", "Pending"]]));
  assert.throws(
    () => validatePlan(incomplete, { mode: "release" }),
    /plan release task TASK-169 must be Complete/u,
  );
});

void test("hashes an opened plan and detects mutation or replacement on revalidation", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-identity-"));
  try {
    const planPath = join(fixture, "PLAN.md");
    const source = releasePlan();
    writeFileSync(planPath, source);
    const initial = assertPlan(fixture, { mode: "release" });
    assert.match(initial.digest, /^[a-f0-9]{64}$/u);

    appendFileSync(planPath, "\n");
    assert.throws(
      () => assertPlan(fixture, { mode: "release", expected: initial }),
      /plan file changed while the release gate was running/u,
    );

    const previousPath = join(fixture, "PLAN.previous");
    renameSync(planPath, previousPath);
    writeFileSync(planPath, source);
    assert.throws(
      () => assertPlan(fixture, { mode: "release", expected: initial }),
      /plan file changed while the release gate was running/u,
    );
    const restored = assertPlan(fixture, { mode: "release" });
    assert.equal(restored.digest, initial.digest);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a same-inode mutation restored to the original bytes", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-restore-"));
  try {
    const planPath = join(fixture, "PLAN.md");
    const source = releasePlan();
    writeFileSync(planPath, source);
    const initial = assertPlan(fixture, { mode: "release" });
    const originalInode = statSync(planPath).ino;
    const mutated = source.replace("Fixture task", "Mutated task");
    writeFileSync(planPath, mutated);
    writeFileSync(planPath, source);
    assert.equal(statSync(planPath).ino, originalInode);
    assert.throws(
      () => assertPlan(fixture, { mode: "release", expected: initial }),
      /plan file changed while the release gate was running/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test(
  "opens only a regular non-symlink plan file",
  { skip: process.platform === "win32" },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-symlink-"));
    const target = join(fixture, "target.md");
    try {
      writeFileSync(target, releasePlan());
      symlinkSync(target, join(fixture, "PLAN.md"));
      assert.throws(
        () => assertPlan(fixture, { mode: "release" }),
        /plan file is not a regular file/u,
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test("rejects an oversized plan file before reading or parsing it", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-size-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), "x".repeat(MAX_PLAN_FILE_BYTES + 1));
    assert.throws(() => assertPlan(fixture), /plan file exceeds maximum size/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("requires exactly one dependency declaration for every task", () => {
  const dependencyLine = "- **Depends on:** None\n";
  const missing = releasePlan().replace(dependencyLine, "");
  assert.throws(
    () => validatePlan(missing, { mode: "release" }),
    /plan task TASK-001 has no dependency declaration/u,
  );

  const duplicate = releasePlan().replace(dependencyLine, `${dependencyLine}${dependencyLine}`);
  assert.throws(
    () => validatePlan(duplicate, { mode: "release" }),
    /plan task TASK-001 has duplicate dependency declarations/u,
  );
});

void test("requires the canonical finding table and exact terminal dispositions in release mode", () => {
  const source = releasePlan();
  assert.doesNotThrow(() => validatePlan(source, { mode: "release" }));
  const firstRow = `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`;
  const table = canonicalDispositionTable();

  assert.throws(
    () => validatePlan(source.replace(table, ""), { mode: "release" }),
    /canonical finding disposition table is missing/u,
  );
  assert.throws(
    () => validatePlan(`${source}\n${table}`, { mode: "release" }),
    /canonical finding disposition table is duplicated/u,
  );

  const prefix = source.replace(
    firstRow,
    "| PERF-01, PERF-03 | Implemented eventually maybe | TASK-076-TASK-083 |",
  );
  assert.throws(() => validatePlan(prefix, { mode: "release" }), /unresolved disposition/u);

  const omitted = source.replace(`${firstRow}\n`, "");
  assert.throws(
    () => validatePlan(omitted, { mode: "release" }),
    /canonical finding disposition table has 55 rows/u,
  );

  const extra = source.replace(
    `${firstRow}\n`,
    `${firstRow}\n| EXTRA-001 | Implemented | TASK-001 |\n`,
  );
  assert.throws(
    () => validatePlan(extra, { mode: "release" }),
    /canonical finding disposition table has 57 rows/u,
  );
  const detachedExtra = `${source}\n| EXTRA-001 | Implemented eventually maybe | TASK-001 |`;
  assert.throws(
    () => validatePlan(detachedExtra, { mode: "release" }),
    /unresolved disposition|finding table contains an extra row/u,
  );

  const duplicate = source.replace(firstRow, `| ${CANONICAL_FINDING_ROWS[1].join(" | ")} |`);
  assert.throws(
    () => validatePlan(duplicate, { mode: "release" }),
    /finding table row is duplicated/u,
  );

  const blank = source.replace(firstRow, "|  | Implemented | TASK-076-TASK-083 |");
  assert.throws(() => validatePlan(blank, { mode: "release" }), /blank finding/u);

  const omittedColumn = source.replace(
    "| Findings | Final disposition | Owning tasks |",
    "| Findings | Final disposition |",
  );
  assert.throws(
    () => validatePlan(omittedColumn, { mode: "release" }),
    /canonical finding disposition table header is invalid/u,
  );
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

  const unsupported = fixturePlan(
    [task("TASK-001")],
    "| Finding | Final disposition |\n| --- | --- |\n| AUDIT-1 | Explicitly unsupported |\n",
  );
  assert.doesNotThrow(() => validatePlan(unsupported));
  assert.deepEqual(TERMINAL_DISPOSITIONS, [
    "Implemented",
    "Removed",
    "Rejected with evidence",
    "Explicitly unsupported",
  ]);
});

void test("rejects unresolved structured finding records", () => {
  const source = fixturePlan(
    [task("TASK-001")],
    "## Audit\n\n- **ID:** AUDIT-2\n- **Disposition:** In Progress\n",
  );
  assert.throws(() => validatePlan(source), /plan finding AUDIT-2 has unresolved disposition/u);
});

void test("requires terminal disposition and ownership for reviewer records", () => {
  const source = fixturePlan(
    [task("TASK-001")],
    "ID: REVIEW-001\nSeverity: P1\nProblem: unresolved\n",
  );
  assert.throws(() => validatePlan(source), /plan finding REVIEW-001 has unresolved disposition/u);

  const missingOwner = fixturePlan(
    [task("TASK-001")],
    "ID: REVIEW-002\nSeverity: P0\nFinal disposition: Implemented\n",
  );
  assert.throws(
    () => validatePlan(missingOwner),
    /reviewer finding REVIEW-002 has no owning task/u,
  );

  const missingIdentifier = fixturePlan(
    [task("TASK-001")],
    "Severity: P0\nFinal disposition: Implemented\nOwning tasks: TASK-001\n",
  );
  assert.throws(() => validatePlan(missingIdentifier), /reviewer finding P0 has no identifier/u);

  const resolved = fixturePlan(
    [task("TASK-001")],
    "ID: REVIEW-003\nSeverity: **P1**\nFinal disposition: Removed\nOwning tasks: TASK-001\n",
  );
  assert.doesNotThrow(() => validatePlan(resolved));
});

void test("rejects nested and hidden reviewer records during structural census", () => {
  const source = fixturePlan([task("TASK-001")]);
  const variants = [
    "> Severity: P0\n> Final disposition: Implemented\n> Owning tasks: TASK-001",
    "> **Severity:** **P0**",
    "> Severity: P&#48;",
    "> Severity: [P0](https://example.test)",
    "> Severity: `P0`",
    "> | [EXTRA-001] | Implemented | TASK-001 |",
    "Severity: [P0]\n[P0]: /url",
    "<!--\nSeverity: P1\nFinal disposition: Implemented\nOwning tasks: TASK-001\n-->",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`),
      /hidden or masked duplicate (?:reviewer finding|finding evidence) declaration/u,
    );
  }
});

void test("rejects normalized reviewer labels split by bounded inline Markdown", () => {
  const source = fixturePlan([task("TASK-001")]);
  const variants = [
    "> Sever<!--x-->ity: P0\n> Final disposition: Implemented\n> Owning tasks: TASK-001",
    "<!--\nSever<!--x-->ity: P1\nFinal disposition: Implemented\nOwning tasks: TASK-001\n-->",
    "> **Sever**ity: P0\n> Final disposition: Implemented\n> Owning tasks: TASK-001",
    "> Sev[erity](https://example.test): P1\n> Final disposition: Implemented\n> Owning tasks: TASK-001",
    "> Sev&#101;rity: P0\n> Final disposition: Implemented\n> Owning tasks: TASK-001",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`),
      /hidden or masked duplicate reviewer finding declaration/u,
    );
  }
});

void test("censuses reviewer severity records hidden in indented code", () => {
  const source = releasePlan();
  const variants = [
    "    Severity: P0",
    ">     Severity: P1",
    "    Sever<!--x-->ity: P0",
    "    Severity: P&#49;",
    "<!--\nSeverity: P1\nFinal disposition: Implemented\nOwning tasks: TASK-001\n-->",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`, { mode: "release" }),
      /hidden or masked duplicate reviewer finding declaration/u,
    );
  }
});

void test("blocks root reviewer severity records in release mode", () => {
  const source = releasePlan();
  for (const severity of ["P0", "P1", "P4", ""]) {
    assert.throws(
      () =>
        validatePlan(
          `${source}\nSeverity: ${severity}\nProblem: unresolved\nFinal disposition: Implemented\nOwning tasks: TASK-001\n`,
          { mode: "release" },
        ),
      /reviewer finding declaration|reviewer finding block is not allowed/u,
      severity,
    );
  }
  assert.throws(
    () =>
      validatePlan(
        `${source}\nSever<!--x-->ity: P1\nProblem: unresolved\nFinal disposition: Implemented\nOwning tasks: TASK-001\n`,
        { mode: "release" },
      ),
    /reviewer finding declaration/u,
  );
});

void test("allows reviewer format examples inside release fences", () => {
  const source = fixturePlan(
    CANONICAL_TASK_IDS.map((id) => task(id, "Complete")),
    `${canonicalDispositionTable()}\n\n` +
      "```text\nID:\nSeverity: P0\nFinal disposition: Implemented\nOwning tasks: TASK-001\n```\n",
  );
  assert.doesNotThrow(() => validatePlan(source, { mode: "release" }));

  const normalizedExample = fixturePlan(
    CANONICAL_TASK_IDS.map((id) => task(id, "Complete")),
    `${canonicalDispositionTable()}\n\n` +
      "```text\nSever<!--x-->ity: P0\nFinal disposition: Implemented\nOwning tasks: TASK-001\n```\n",
  );
  assert.doesNotThrow(() => validatePlan(normalizedExample, { mode: "release" }));
});

void test("bounds plan source size and line length before Markdown parsing", () => {
  assert.throws(
    () => validatePlan("x".repeat(MAX_PLAN_FILE_BYTES + 1)),
    /plan source exceeds maximum size/u,
  );
  assert.throws(
    () => validatePlan(`x`.repeat(MAX_PLAN_LINE_LENGTH + 1)),
    /plan line 1 exceeds maximum length/u,
  );
  assert.throws(
    () => markdownLineRecords(`x`.repeat(MAX_PLAN_LINE_LENGTH + 1)),
    /plan line 1 exceeds maximum length/u,
  );
  assert.throws(
    () => markdownLineRecords(Array.from({ length: MAX_PLAN_LINES + 1 }, () => "x").join("\n")),
    /plan source exceeds maximum line count/u,
  );
});

void test("bounds task and reviewer block scans", () => {
  const tooManyTasks = Array.from(
    { length: MAX_PLAN_TASKS + 1 },
    () => "### [TASK-001] Fixture",
  ).join("\n");
  assert.throws(() => parsePlan(tooManyTasks), /plan task count exceeds maximum/u);

  const longReviewerBlock = fixturePlan(
    [task("TASK-001")],
    `ID: REVIEW-001\nSeverity: P1\n${Array.from({ length: 256 }, () => "Problem: detail").join("\n")}\nFinal disposition: Implemented\nOwning tasks: TASK-001\n`,
  );
  assert.throws(
    () => validatePlan(longReviewerBlock),
    /(?:reviewer finding|finding) block exceeds maximum length/u,
  );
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

void test("CLI only applies the strict inventory and completion gate in release mode", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-release-cli-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), releasePlan());
    const result = spawnSync(process.execPath, [MODULE_PATH, "--release", fixture], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /plan: valid \(188 tasks, sha256 [a-f0-9]{64}\)\n/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("npm plan check forwards an explicit release mode", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-plan-validator-npm-"));
  try {
    writeFileSync(join(fixture, "PLAN.md"), releasePlan());
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(npm, ["run", "plan:check", "--", "--release", fixture], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        npm_config_audit: "false",
        npm_config_fund: "false",
        npm_config_progress: "false",
        npm_config_update_notifier: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /plan: valid \(188 tasks, sha256 [a-f0-9]{64}\)\n/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("parses task headings without treating ordinary headings as tasks", () => {
  const source = `## Notes\n\n\`\`\`markdown\n### [TASK-999] Not a task\n- **Status:** Unknown\n\`\`\`\n\n${task("TASK-001")}\n## End\n`;
  assert.equal(parsePlan(source).length, 1);
  const adjacent = [
    "### [TASK-001] first",
    "- **Status:** Complete",
    "- **Depends on:** None",
    "### [TASK-002] second",
    "- **Status:** Pending",
    "- **Depends on:** TASK-001",
  ].join("\n");
  assert.deepEqual(
    parsePlan(adjacent).map(({ id }) => id),
    ["TASK-001", "TASK-002"],
  );
});

void test("recognizes up to three heading spaces but excludes four-space code", () => {
  const source = [
    "    ### [TASK-999] Indented code",
    "    - **Status:** Unknown",
    "    - **Depends on:** TASK-404",
    "   ### [TASK-001] Three-space task",
    "   - **Status:** Pending",
    "   - **Depends on:** None",
  ].join("\n");
  assert.deepEqual(
    parsePlan(source).map(({ id }) => id),
    ["TASK-001"],
  );
});

void test("masks nested container fences and their indented code", () => {
  const source = [
    "> - ```markdown",
    ">   ### [TASK-999] Nested fenced task",
    ">   - **Status:** Unknown",
    ">   - **Depends on:** TASK-404",
    ">   ```",
    "    ### [TASK-998] Indented task",
    "    - **Status:** Unknown",
    "    - **Depends on:** TASK-404",
    task("TASK-001"),
  ].join("\n");
  assert.deepEqual(
    parsePlan(source).map(({ id }) => id),
    ["TASK-001"],
  );
});

void test("requires task fields to remain in the active task block", () => {
  const source = [
    "### [TASK-001] Task without fields",
    "",
    "## Notes",
    "- **Status:** Complete",
    "- **Depends on:** None",
  ].join("\n");
  assert.throws(() => parsePlan(source), /plan task TASK-001 has no status/u);
});

void test("ignores fenced task fields and rejects an unclosed fence", () => {
  const source = `${task("TASK-001")}\n\`\`\`text\n- **Status:** Unknown\n- **Depends on:** TASK-404\nemoji: 🧪\n\`\`\`\n`;
  assert.doesNotThrow(() => validatePlan(source));
  assert.throws(
    () => parsePlan(`${task("TASK-001")}\n\`\`\`text\n`),
    /plan contains an unclosed code fence/u,
  );
});

void test("uses CommonMark fence closers and keeps pseudo-closers fenced", () => {
  const pseudoCloser = `${task("TASK-001")}\n\`\`\`text\n${task("TASK-999", "Unknown")}\n\`\`\` trailing text\n`;
  assert.throws(() => parsePlan(pseudoCloser), /plan contains an unclosed code fence/u);

  const validCloser = `${task("TASK-001")}\n\`\`\`text\n- **Status:** Unknown\n\`\`\`   \n`;
  assert.doesNotThrow(() => validatePlan(validCloser));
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

void test("rejects finding declarations in extra-width tables and aliased tables", () => {
  const source = releasePlan();
  const twoColumn = `${source}\n\n| EXTRA-001 | Implemented |\n| --- | --- |\n`;
  assert.throws(
    () => validatePlan(twoColumn, { mode: "release" }),
    /finding table contains an extra declaration|canonical finding disposition table/u,
  );

  const fourColumn = `${source}\n\n| Notes | EXTRA-002 | Implemented | evidence |\n| --- | --- | --- | --- |\n`;
  assert.throws(
    () => validatePlan(fourColumn, { mode: "release" }),
    /finding table contains an extra declaration|canonical finding disposition table/u,
  );

  const aliased = `${source}\n\n| ID | Resolution | Owner |\n| --- | --- | --- |\n| EXTRA-003 | Implemented | release |\n`;
  assert.throws(
    () => validatePlan(aliased, { mode: "release" }),
    /canonical finding disposition table/u,
  );

  const standalone = `${source}\n\n## Audit\n- **ID:** EXTRA-004\n- **Disposition:** Implemented\n`;
  assert.throws(
    () => validatePlan(standalone, { mode: "release" }),
    /finding (?:block|field) is not allowed/u,
  );
});

void test("rejects task and finding declarations hidden by Markdown containers", () => {
  const source = releasePlan();
  const nestedInventory = source
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`))
    .join("\n");
  assert.throws(
    () => validatePlan(nestedInventory, { mode: "release" }),
    /plan has no task headings|document root/u,
  );

  const nestedFields = source.replace(
    "- **Status:** Complete\n- **Depends on:** None",
    "- wrapper\n  - **Status:** Complete\n  - **Depends on:** None",
  );
  assert.throws(
    () => validatePlan(nestedFields, { mode: "release" }),
    /plan task TASK-001 has no status|document root/u,
  );

  const nestedTable = source.replace(
    /\| Findings \| Final disposition \| Owning tasks \|[\s\S]*$/u,
    (table) => table.replace(/^/gmu, "  "),
  );
  assert.throws(
    () => validatePlan(nestedTable, { mode: "release" }),
    /canonical finding disposition table|document root/u,
  );
});

void test("normalizes Markdown in extra finding declarations before rejecting them", () => {
  const source = releasePlan();
  const declarations = [
    "| *extra-001* | **Implemented** | TASK-001 |",
    "| [extra-002](https://example.test) | _Removed_ | TASK-001 |",
    "| [EXTRA-003] | **Rejected with evidence** | TASK-001 |",
  ];
  for (const declaration of declarations) {
    assertPlanRejects(
      source,
      declaration,
      "release",
      /finding table contains an extra declaration|canonical finding disposition table/u,
    );
  }
});

void test("rejects release evidence hidden in HTML comments", () => {
  const source = releasePlan();
  assert.throws(
    () =>
      validatePlan(
        `<!--
${source}
-->`,
        { mode: "release" },
      ),
    /hidden or masked|no task headings|unsupported HTML/u,
  );
});

void test("rejects a second release inventory nested in a list continuation", () => {
  const source = releasePlan();
  const nested = ["- wrapper", ...source.split("\n").map((line) => `    ${line}`)].join("\n");
  assert.throws(
    () => validatePlan(`${source}\n\n${nested}`, { mode: "release" }),
    /document root|hidden or masked|canonical finding disposition table/u,
  );
});

void test("normalizes HTML character references and inline images in extra finding rows", () => {
  const source = releasePlan();
  const declarations = [
    "| Notes | Values |\n| --- | --- |\n| EXTRA&#45;001 | &#73;mplemented |",
    "| Notes | Values | Owner |\n| --- | --- | --- |\n| EXTRA&hyphen;002 | Removed | release |",
    "| Notes | Values | Owner | Extra |\n| --- | --- | --- | --- |\n| EXTRA&#x2d;003 | &#82;emoved | release | x |",
    "| Notes | Values |\n| --- | --- |\n| ![EXTRA&#45;004](https://example.test) | ![Implemented](https://example.test) |",
  ];
  for (const declaration of declarations) {
    assertPlanRejects(
      source,
      `\n${declaration}`,
      "release",
      /finding table contains an extra declaration|canonical finding disposition table/u,
    );
  }
});

void test("rejects exact declarations appended in code and raw-text containers", () => {
  const source = releasePlan();
  const findingRow = `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`;
  const duplicates = [
    "```markdown\n### [TASK-001] duplicate\n```",
    "```markdown\n- **Status:** Complete\n```",
    "    - **Depends on:** None",
    `    ${findingRow}`,
    "<?sytui-plan?> - **Status:** Complete",
    "<![CDATA[- **Depends on:** None]]>",
    `<?sytui-plan?> ${findingRow}`,
    `<![CDATA[${findingRow}]]>`,
    "<?sytui-plan\n- **Status:** Complete\n?>",
    "<?sytui-plan\n- **Status:** Complete\n?>",
    "<![CDATA[\n- **Depends on:** None\n]]>",
  ];
  for (const duplicate of duplicates) {
    assertPlanRejects(source, duplicate);
  }

  const ordinaryExample = `${source}
\x60\x60\x60markdown
### [TASK-999] Example only
- **Status:** Unknown
- **Depends on:** TASK-404
| Finding | Final disposition |
| --- | --- |
| AUDIT-001 | Accepted |
\x60\x60\x60
This prose mentions - **Status:** Unknown as an example.
`;
  assert.doesNotThrow(() => validatePlan(ordinaryExample, { mode: "release" }));
});

void test("rejects canonical declarations anywhere in hidden container payloads", () => {
  const source = releasePlan();
  const field = "- **Status:** Complete";
  const row = `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`;
  const duplicates = [
    `<?sytui-plan note ${field}?>`,
    `<?sytui-plan note ${row}?>`,
    "<!--\nordinary\n### [TASK&#45;001] hidden\n-->",
    `<!--\nordinary\n${field} -->`,
    `<!--\nordinary\n${row} -->`,
    `<?sytui-plan\nordinary\n${field} ?>`,
    `<?sytui-plan\nordinary\n${row} ?>`,
    `<![CDATA[\nordinary\n${field}]]>`,
    `<![CDATA[\nordinary\n${row}]]>`,
    `<div>\nordinary\n${field}</div>`,
    `<div>\nordinary\n${row}</div>`,
  ];
  for (const duplicate of duplicates) {
    assertPlanRejects(source, duplicate);
  }

  const ordinary = [
    "<!--\nordinary\n- **Status:** Pending -->",
    '<!-- data="- **Status:** Pending" -->',
    '<!-- ("- **Depends on:** TASK-999") -->',
  ];
  for (const example of ordinary) {
    assert.doesNotThrow(() => validatePlan(`${source}\n${example}`, { mode: "release" }));
  }
});

void test("scans complete HTML comment payloads and quoted attributes", () => {
  const source = releasePlan();
  const field = "- **Status:** Complete";
  const dependency = "- **Depends on:** None";
  const owner = "- **Owner:** fixture";
  const row = `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`;
  for (const comment of [
    `<!-- data="${field}" -->`,
    `<!-- <x data="${field}"/> -->`,
    `<!-- ("${field}") -->`,
    `<!-- data='${dependency}' -->`,
    `<!-- <?plan ${field}?> -->`,
    `<!-- <?plan data="${dependency}"?> -->`,
    `<!-- <![CDATA[${dependency}]]> -->`,
    `<!-- <![CDATA[${row}]]> -->`,
    `<!-- data="${row}" -->`,
    `<!--\nordinary\n${field} -->`,
    `<!-- data="${owner}" -->`,
  ]) {
    assertPlanRejects(source, comment, "release", /hidden|masked|structural census/u);
  }
});

void test("rejects exact release declarations in every CommonMark HTML block class", () => {
  const source = releasePlan();
  const declarations = [
    "### [TASK-001] Hidden task heading",
    "- **Status:** Complete",
    "- **Depends on:** None",
    "| Findings | Final disposition | Owning tasks |",
    `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`,
  ];
  const rawBlocks = [
    (value) => `<pre>${value}</pre>`,
    (value) => `<pre>\n${value}\n</pre>`,
    (value) => `<pre>\n${value}`,
    (value) => `<!--${value}-->`,
    (value) => `<!--\n${value}\n-->`,
    (value) => `<!--\n${value}`,
    (value) => `<?sytui-plan ${value} ?>`,
    (value) => `<?sytui-plan\n${value}\n?>`,
    (value) => `<?sytui-plan\n${value}`,
    (value) => `<!DOCTYPE ${value}>`,
    (value) => `<!DOCTYPE\n${value}\n>`,
    (value) => `<!DOCTYPE\n${value}`,
    (value) => `<![CDATA[${value}]]>`,
    (value) => `<![CDATA[\n${value}\n]]>`,
    (value) => `<![CDATA[\n${value}`,
    (value) => `<div>\n${value}\n</div>`,
    (value) => `<div>\n${value}`,
    (value) => `<custom-element>\n${value}\n</custom-element>`,
    (value) => `<custom-element>\n${value}\n\n</custom-element>`,
    (value) => `</custom-element>\n${value}`,
  ];
  for (const rawBlock of rawBlocks) {
    for (const declaration of declarations) {
      const wrapped = rawBlock(declaration);
      assertPlanRejects(source, wrapped);
      assertPlanRejects(source, wrapped, "progress");
    }
  }

  const type6Tags = [
    "basefont",
    "frame",
    "frameset",
    "menuitem",
    "noframes",
    "optgroup",
    "option",
    "param",
    "search",
    "source",
  ];
  for (const tag of type6Tags) {
    const wrapped = `<${tag}>\n${declarations[4]}\n</${tag}>`;
    assertPlanRejects(source, wrapped);
    assertPlanRejects(source, wrapped, "progress");
  }
});

void test("allows only noncanonical HTML comments in release mode", () => {
  const source = releasePlan();
  const payload = [
    "### [TASK-999] Example only",
    "- **Status:** Pending",
    "- **Depends on:** TASK-999",
    "| Notes | Outcome | Owner |",
    "| EXTRA-001 | Accepted | TASK-999 |",
  ].join("\n");
  assert.doesNotThrow(() => validatePlan(`${source}\n<!--\n${payload}\n-->`, { mode: "release" }));
  for (const wrapper of [
    `<pre>\n${payload}\n</pre>`,
    `<?sytui-plan\n${payload}\n?>`,
    `<!DOCTYPE\n${payload}\n>`,
    `<![CDATA[\n${payload}\n]]>`,
    `<div>\n${payload}\n</div>`,
    `<custom-element>\n${payload}\n</custom-element>`,
  ]) {
    assert.throws(
      () => validatePlan(`${source}\n${wrapper}`, { mode: "release" }),
      /unsupported raw HTML|ambiguous malformed/u,
    );
  }
});

void test("uses the CommonMark raw HTML start grammar in release mode", () => {
  const source = releasePlan();
  for (const rawBlock of [
    "<pre>\nordinary\n</pre>",
    "<script>\nordinary\n</script>",
    "<style>\nordinary\n</style>",
    "<textarea>\nordinary\n</textarea>",
    "<?plan\nordinary\n?>",
    "<!DOCTYPE\nordinary\n>",
    "<!doctype>\nordinary\n>",
    "<![CDATA[\nordinary\n]]>",
    "<div/>\nordinary\n",
    "</div>\nordinary\n",
    "<custom-element/>\nordinary\n",
    "</custom-element>\nordinary\n",
    "<custom-element>\nordinary\n\n",
    '<custom-element attr="unterminated\nordinary',
    "<custom-element/ >\nordinary",
  ]) {
    assert.throws(
      () => validatePlan(`${source}\n${rawBlock}`, { mode: "release" }),
      /unsupported raw HTML|ambiguous malformed|unclosed HTML comment/u,
    );
  }
  for (const inlineHtml of ["<pre/>", "</pre>", "<https://example.test>", "<custom-element>text"]) {
    assert.doesNotThrow(() => validatePlan(`${source}\n${inlineHtml}`, { mode: "release" }));
  }
});

void test("tokenizes every line ending before parsing each raw HTML block class", () => {
  const source = releasePlan();
  const declaration = "- **Status:** Complete";
  const rawBlocks = [
    (value) => `<pre>\n${value}\n</pre>`,
    (value) => `<!--\n${value}\n-->`,
    (value) => `<?sytui-plan\n${value}\n?>`,
    (value) => `<!DOCTYPE\n${value}\n>`,
    (value) => `<![CDATA[\n${value}\n]]>`,
    (value) => `<div>\n${value}\n</div>`,
    (value) => `<custom-element>\n${value}\n</custom-element>`,
  ];
  for (const ending of MARKDOWN_LINE_ENDINGS) {
    const normalizedSource = source.replaceAll("\n", ending);
    for (const rawBlock of rawBlocks) {
      const normalizedBlock = rawBlock(declaration).replaceAll("\n", ending);
      assert.throws(
        () => validatePlan(`${normalizedSource}${ending}${normalizedBlock}`, { mode: "release" }),
        /hidden|masked|structural census|unsupported raw HTML|unclosed HTML comment/u,
      );
    }
  }
});

void test("resets comments before each forbidden raw HTML block class", () => {
  const forbiddenBlocks = [
    "<pre>\nordinary\n</pre>",
    "<?sytui-plan\nordinary\n?>",
    "<!DOCTYPE\nordinary\n>",
    "<![CDATA[\nordinary\n]]>",
    "<div>\nordinary\n</div>",
    "<custom-element>\nordinary\n</custom-element>",
  ];
  for (const ending of MARKDOWN_LINE_ENDINGS) {
    for (const block of forbiddenBlocks) {
      const source = `<!-- ordinary -->${ending}${block.replaceAll("\n", ending)}`;
      assert.throws(
        () => markdownLineRecords(source, { releaseMode: true }),
        /unsupported raw HTML/u,
      );
    }
  }
});

void test("matches the CommonMark 0.31.2 type-6 tag inventory", () => {
  const expectedType6Tags = new Set(
    `address article aside base basefont blockquote body caption center col colgroup dd details
dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 p
head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option param
search section summary table tbody td tfoot th thead title tr track ul`.split(/\s+/u),
  );
  assert.deepEqual(HTML_TYPE_6_TAGS, expectedType6Tags);
  const source = fixturePlan([task("TASK-001")], canonicalDispositionTable());
  for (const tag of expectedType6Tags) {
    assert.doesNotThrow(() => validatePlan(`${source}\n<${tag}>ordinary</${tag}>`));
    for (const declaration of SAME_LINE_TYPE6_DECLARATIONS) {
      assertPlanRejects(source, `<${tag}>${declaration}</${tag}>`, "progress");
    }
  }
  for (const tag of ["meta", "source"]) {
    assert.doesNotThrow(() => markdownLineRecords(`paragraph\n<${tag}>`, { releaseMode: true }));
    assert.doesNotThrow(() =>
      markdownLineRecords(`paragraph\n<${tag} attr="value">`, { releaseMode: true }),
    );
  }
});

void test("starts type-6 blocks from partial tags split at a boundary", () => {
  for (const tag of ["div", "option", "table"]) {
    for (const opening of [`<${tag}`, `<${tag} attr="unterminated`]) {
      const records = markdownLineRecords(`${opening}\nvisible`);
      assert.equal(records.at(-1)?.unsupportedText, "visible");
    }
  }
});

void test("terminates every CommonMark HTML block class at its boundary", () => {
  const blocks = [
    "<pre>\ninside\n</pre>",
    "<!-- inside\n-->",
    "<?plan\ninside\n?>",
    "<!DOCTYPE\ninside\n>",
    "<![CDATA[\ninside\n]]>",
    "<div>\ninside\n\n",
    "<custom-element>\ninside\n\n",
  ];
  for (const [index, block] of blocks.entries()) {
    const records = markdownLineRecords(`${block}\nvisible-${String(index)}`);
    assert.equal(records.at(-1)?.visibleLine, `visible-${String(index)}`);
  }
});

void test("does not let type-7 tags interrupt paragraphs but rejects malformed starts", () => {
  assert.doesNotThrow(() =>
    markdownLineRecords("paragraph\n<custom-element>\ncontinued", { releaseMode: true }),
  );
  assert.throws(
    () => markdownLineRecords("<custom-element>", { releaseMode: true }),
    /unsupported raw HTML/u,
  );
  assert.throws(
    () =>
      markdownLineRecords('paragraph\n<custom-element attr="unterminated', {
        releaseMode: true,
      }),
    /ambiguous malformed/u,
  );
});

void test("keeps type-7 HTML after every non-paragraph leaf in every line ending", () => {
  const leaves = [
    ["[reference]: /url"],
    ["Title", "==="],
    ["# heading"],
    ["---"],
    ["```", "code", "```"],
    ["    code"],
    [">"],
    ["-"],
    ["| row |"],
  ];
  for (const ending of MARKDOWN_LINE_ENDINGS) {
    assert.doesNotThrow(() =>
      markdownLineRecords(`paragraph${ending}    continuation${ending}<custom-element>`, {
        releaseMode: true,
      }),
    );
    for (const leaf of leaves) {
      const source = `${leaf.join(ending)}${ending}<custom-element>`;
      assert.throws(
        () => markdownLineRecords(source, { releaseMode: true }),
        /unsupported raw HTML/u,
      );
      const quoted = leaf.map((line) => `> ${line}`).join(ending);
      assert.throws(
        () => markdownLineRecords(`${quoted}${ending}> <custom-element>`, { releaseMode: true }),
        /unsupported raw HTML/u,
      );
    }
  }
});

void test("reparses HTML comment close tails and only allows comment tails", () => {
  const allowed = [
    "<!-- first -->",
    "<!-- first --> <!-- second -->",
    "<!-- first -->\t<!-- second -->   ",
    "<!-- first\n--> <!-- second -->",
  ];
  const rejected = [
    "<!-- first --> text",
    "<!-- first --><custom-element>",
    "<!-- first --> <!-- second --><custom-element>",
    "<!-- first\n--> <custom-element>",
    "<!-- first\n--> <!-- second --><custom-element>",
  ];
  for (const ending of MARKDOWN_LINE_ENDINGS) {
    for (const source of allowed) {
      assert.doesNotThrow(() =>
        markdownLineRecords(source.replaceAll("\n", ending), { releaseMode: true }),
      );
    }
    for (const source of rejected) {
      assert.throws(
        () => markdownLineRecords(source.replaceAll("\n", ending), { releaseMode: true }),
        /unsupported raw HTML/u,
      );
    }
  }
});

void test("normalizes more than eight nested inline wrappers in every finding table width", () => {
  const source = releasePlan();
  const wrappers = [
    (value) => `![${value}](https://example.test)`,
    (value) => `![${value}][reference]`,
    (value) => `[${value}]()`,
  ];
  for (const wrapper of wrappers) {
    assert.equal(normalizeMarkdownInline(nestedInline("EXTRA-001", wrapper)), "EXTRA-001");
    assert.equal(normalizeMarkdownInline(nestedInline("Implemented", wrapper)), "Implemented");
  }
  for (const columnCount of [2, 3, 4]) {
    for (const [index, wrapper] of wrappers.entries()) {
      const cells = Array.from({ length: columnCount }, (_, cellIndex) => {
        if (cellIndex === 0) return nestedInline(`EXTRA-00${index + 1}`, wrapper);
        if (cellIndex === 1) return nestedInline("Implemented", wrapper);
        return "release";
      });
      const table = [
        `| ${Array.from({ length: columnCount }, (_, cellIndex) => `Column ${String(cellIndex + 1)}`).join(" | ")} |`,
        `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`,
        `| ${cells.join(" | ")} |`,
      ].join("\n");
      assert.throws(
        () => validatePlan(`${source}\n\n${table}`, { mode: "release" }),
        /finding table contains an extra declaration|canonical finding disposition table/u,
      );
    }
  }
});

void test("bounds deeply nested inline links without quadratic rescanning", () => {
  const nested = nestedInline(
    "EXTRA-001",
    (value) => `[${value}](https://example.test)`,
    MAX_INLINE_NESTING + 1,
  );
  assert.throws(() => normalizeMarkdownInline(nested), /inline nesting exceeds maximum depth/u);

  const manyLinks = "[x](u) ".repeat(10_000);
  assert.equal(normalizeMarkdownInline(manyLinks), "x ".repeat(10_000).trim());
  const unmatchedAngles = "<".repeat(32_768);
  assert.equal(normalizeMarkdownInline(unmatchedAngles), unmatchedAngles);
});

void test("bounds nested Markdown containers before structural census", () => {
  const nestedQuotes = `${"> ".repeat(MAX_CONTAINER_NESTING + 1)}visible`;
  assert.throws(
    () => markdownLineRecords(nestedQuotes),
    /plan Markdown container nesting exceeds maximum depth/u,
  );
});

void test("rejects finding tables reached by lazy list or blockquote continuation", () => {
  for (const ending of MARKDOWN_LINE_ENDINGS) {
    const tasks = CANONICAL_TASK_IDS.map((id) =>
      task(id, "Complete").replaceAll("\n", ending),
    ).join(ending);
    const table = canonicalDispositionTable().replaceAll("\n", ending);
    for (const container of ["- lazy list paragraph", "> lazy blockquote paragraph"]) {
      assert.throws(
        () => validatePlan(`${tasks}${ending}${container}${ending}${table}`, { mode: "release" }),
        /canonical finding disposition table is missing|document root|structural census/u,
        `${JSON.stringify(ending)} ${container}`,
      );
    }
  }
});

void test("rejects a complete release plan in every unsupported Markdown or HTML container", () => {
  const source = releasePlan();
  const wrappers = [
    (value) => `<style>\n${value}\n</style>`,
    (value) => `<textarea>\n${value}\n</textarea>`,
    (value) => `<?sytui-plan\n${value}\n?>`,
    (value) => `<![CDATA[\n${value}\n]]>`,
    (value) => `<div>\n${value}\n</div>`,
    (value) =>
      `- wrapper\n${value
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n")}`,
    (value) => `\x60\x60\x60markdown\n${value}\n\x60\x60\x60`,
  ];
  for (const wrap of wrappers) {
    assert.throws(
      () => validatePlan(wrap(source), { mode: "release" }),
      /hidden|masked|document root|structural census|no task headings|unsupported raw HTML/u,
    );
  }
});

void test("allows ordinary task references in comments and rolling task lanes", () => {
  const source = `${releasePlan()}\n<!-- TASK-999 is only a historical reference. -->\n`;
  assert.doesNotThrow(() =>
    validatePlan(
      `${source}\n| ID | Status | Owner |\n| --- | --- | --- |\n| TASK-001 | Complete | release |\n`,
      { mode: "release" },
    ),
  );
});

void test("renders entities, comments, tags, links, images, escapes, emphasis, and code", () => {
  const cases = [
    ["EXTRA&#45;001", "EXTRA-001"],
    ["EXTRA&hyphen;002", "EXTRA-002"],
    ["EXTRA&#x2d;003", "EXTRA-003"],
    ["EXTRA<!-- ignored -->-004", "EXTRA-004"],
    ["<span>EXTRA-005</span>", "EXTRA-005"],
    ["[EXTRA-006](https://example.test)", "EXTRA-006"],
    ["[EXTRA-007][reference]", "EXTRA-007"],
    ["![EXTRA-008][]", "EXTRA-008"],
    ["\\*EXTRA\\-009\\*", "EXTRA-009"],
    ["`EXTRA-010`", "EXTRA-010"],
  ];
  for (const [value, expected] of cases) {
    assert.equal(normalizeMarkdownInline(value), expected);
  }
});

void test("requires exactly one nonempty owner for every release task", () => {
  const source = releasePlan();
  const owner = "- **Owner:** fixture\n";
  assert.doesNotThrow(() => validatePlan(source, { mode: "release" }));
  for (const [replacement, error] of [
    ["", /plan task TASK-001 has no owner/u],
    [`${owner}- **Owner:** other\n`, /plan task TASK-001 has duplicate owners/u],
    ["- **Owner:** []()\n", /plan task TASK-001 has no owner/u],
  ]) {
    assert.throws(
      () => validatePlan(source.replace(owner, replacement), { mode: "release" }),
      error,
    );
  }
});

void test("progress validation reaches dependency graph errors after structural parsing", () => {
  const source = fixturePlan([
    task("TASK-001", "Pending", ["TASK-404"]),
    task("TASK-002", "Pending"),
  ]);
  assert.throws(
    () => validatePlan(source, { mode: "progress" }),
    /plan task TASK-001 depends on missing task TASK-404/u,
  );
});
