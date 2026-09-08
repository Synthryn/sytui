import assert from "node:assert/strict";
import test from "node:test";
import { CANONICAL_FINDING_ROWS, validatePlan } from "./plan-validator.mjs";
import { normalizeMarkdownInline } from "./plan-validator-markdown.mjs";
import { mappedDeclarationMatches, stripRawPayloadSuffix } from "./plan-validator-html-census.mjs";
import { fixturePlan, releasePlan, task } from "./plan-validator-test-fixtures.mjs";
import {
  MAX_DECLARATION_BOUNDARY_CANDIDATES,
  MAX_DECLARATION_CANDIDATE_BYTES,
  MAX_DECLARATION_CANDIDATES,
  MAX_DECLARATION_WINDOW,
  MAX_INLINE_INPUT_LENGTH,
  MAX_INLINE_NESTING,
  MAX_PLAN_LINE_LENGTH,
} from "./plan-validator-bounds.mjs";

const HIDDEN_DECLARATION_PATTERN = /hidden or masked duplicate/u;
const RAW_PAYLOAD_DECLARATIONS = Object.freeze([
  "### [TASK-001] Hidden task heading",
  "- **Status:** Complete",
  "- **Depends on:** None",
  "- **Owner:** fixture",
  "| Findings | Final disposition | Owning tasks |",
  `| ${CANONICAL_FINDING_ROWS[0].join(" | ")} |`,
]);
const ENTITY_DECLARATIONS = Object.freeze(["- **St&#97;tus:** Complete"]);
const ENTITY_AND_COMMENT_DECLARATIONS = Object.freeze([
  ...ENTITY_DECLARATIONS,
  "- **St<!--x-->atus:** Complete",
]);
const CLOSING_TAIL_DECLARATIONS = Object.freeze([
  ...ENTITY_DECLARATIONS,
  "- **St<!--x-->atus:** Complete",
  "- **Depends on:** None",
  "- **Owner:** fixture",
  "### [TASK-001] Hidden task heading",
]);

function declarationsForRawBlock(index) {
  return index === 1 ? ENTITY_DECLARATIONS : ENTITY_AND_COMMENT_DECLARATIONS;
}

function closingTailDeclarationsForRawBlock(index) {
  return index === 1
    ? CLOSING_TAIL_DECLARATIONS.filter((declaration) => !declaration.includes("<!--"))
    : CLOSING_TAIL_DECLARATIONS;
}

void test("keeps the PLAN TASK-150 parent join acyclic", () => {
  const corrected = fixturePlan([
    task("TASK-149", "Complete"),
    task("TASK-150A", "Pending", ["TASK-149"]),
    task("TASK-150", "Pending", ["TASK-149", "TASK-150A"]),
  ]);
  assert.doesNotThrow(() => validatePlan(corrected));

  const cycle = fixturePlan([
    task("TASK-150", "Pending", ["TASK-150A"]),
    task("TASK-150A", "Pending", ["TASK-150"]),
  ]);
  assert.throws(
    () => validatePlan(cycle),
    /plan dependency cycle: TASK-150 -> TASK-150A -> TASK-150/u,
  );
});

void test("censuses reviewer severity records hidden in indented code", () => {
  const source = releasePlan();
  const variants = [
    "    Severity: P0",
    ">     Severity: P1",
    "<!--\nSeverity: P1\nFinal disposition: Implemented\nOwning tasks: TASK-001\n-->",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`, { mode: "release" }),
      /hidden or masked duplicate reviewer finding declaration/u,
    );
  }
  for (const variant of [
    "    Sever<!--x-->ity: P0",
    "    Severity: P&#49;",
    "```markdown\nSeverity: P0 <tag>\n```",
    "    Severity: P0 <tag>",
  ]) {
    assert.doesNotThrow(() => validatePlan(`${source}\n${variant}`, { mode: "release" }));
  }
});

void test("censuses hidden structured finding declarations", () => {
  const source = releasePlan();
  const variants = [
    "<!--\nID: AUDIT-001\nFinal disposition: Implemented\n-->",
    "<div>\n- **Finding:** AUDIT-002\n- **Disposition:** Removed\n</div>",
    "    - **ID:** AUDIT-003\n    - **Status:** Implemented",
    "> **ID:** AUDIT-004\n> **Resolution:** Rejected with evidence",
    "<!--\n**I**D: [AUDIT-005](https://example.test)\n**Final** disposition: Implemented\n-->",
    "<!--\nFinal disposition: Implemented\n-->",
  ];
  for (const variant of variants) {
    assert.throws(
      () => validatePlan(`${source}\n${variant}`),
      /hidden or masked duplicate finding(?: field)? declaration/u,
    );
  }

  const rootListFinding = `${source}\n- **ID:** AUDIT-006\n- **Final disposition:** Implemented\n`;
  assert.doesNotThrow(() => validatePlan(rootListFinding));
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

void test("censuses declarations before and after every raw HTML closing placement", () => {
  const source = releasePlan();
  const rawBlocks = [
    (value) => `<pre>${value}</pre>tail`,
    (value) => `<!--${value}-->tail`,
    (value) => `<?sytui-plan ${value}?>tail`,
    (value) => `<!DOCTYPE ${value}<span>tail>`,
    (value) => `<![CDATA[${value}]]>tail`,
    (value) => `<div>${value}</div>tail\n\n`,
    (value) => `<custom-element>\n${value}</custom-element>tail\n\n`,
  ];
  for (const rawBlock of rawBlocks) {
    for (const declaration of RAW_PAYLOAD_DECLARATIONS) {
      assert.throws(
        () => validatePlan(`${source}\n${rawBlock(declaration)}`, { mode: "progress" }),
        HIDDEN_DECLARATION_PATTERN,
      );
    }
  }
});

void test("censuses split declarations across every raw HTML block class", () => {
  const source = releasePlan();
  const rawBlocks = [
    (value) => `<pre>${value}</pre>tail`,
    (value) => `<!--${value}-->tail`,
    (value) => `<?sytui-plan ${value}?>tail`,
    (value) => `<!DOCTYPE ${value}<span>tail>`,
    (value) => `<![CDATA[${value}]]>tail`,
    (value) => `<div>${value}</div>tail\n\n`,
    (value) => `<custom-element>\n${value}</custom-element>tail\n\n`,
  ];
  const declarations = [
    "Sever<span></span>ity: P1",
    "- **St<span>atus</span>:** Complete",
    "<span>### [TASK-001] Hidden task heading</span>",
  ];
  for (const rawBlock of rawBlocks) {
    for (const declaration of declarations) {
      assert.throws(
        () => validatePlan(`${source}\n${rawBlock(declaration)}`, { mode: "progress" }),
        HIDDEN_DECLARATION_PATTERN,
      );
    }
  }
});

void test("maps entities and removed comments to closing tails in every raw HTML class", () => {
  const source = releasePlan();
  const rawBlocks = [
    (value) => `<pre>${value}</pre>tail`,
    (value) => `<!--${value}-->tail`,
    (value) => `<?sytui-plan ${value}?>tail`,
    (value) => `<!DOCTYPE ${value}<span>tail>`,
    (value) => `<![CDATA[${value}]]>tail`,
    (value) => `<div>${value}</div>tail\n\n`,
    (value) => `<custom-element>\n${value}</custom-element>tail\n\n`,
  ];
  for (const [index, rawBlock] of rawBlocks.entries()) {
    for (const declaration of declarationsForRawBlock(index)) {
      assert.throws(
        () => validatePlan(`${source}\n${rawBlock(declaration)}`, { mode: "progress" }),
        HIDDEN_DECLARATION_PATTERN,
      );
    }
  }
});

void test("maps declaration starts after stripped raw HTML closing tags", () => {
  const source = releasePlan();
  const rawBlocks = [
    (value) => `<pre>x</pre>${value}`,
    (value) => `<!--x-->${value}`,
    (value) => `<?sytui-plan>x?>${value}`,
    (value) => `<!DOCTYPE x>${value}`,
    (value) => `<![CDATA[x]]>${value}`,
    (value) => `<div>x</div>${value}\n\n`,
    (value) => `<custom-element>\nx</custom-element>${value}\n\n`,
  ];
  for (const [index, rawBlock] of rawBlocks.entries()) {
    for (const declaration of closingTailDeclarationsForRawBlock(index)) {
      assert.throws(
        () => validatePlan(`${source}\n${rawBlock(declaration)}`, { mode: "progress" }),
        HIDDEN_DECLARATION_PATTERN,
      );
    }
  }
});

void test("fails closed beyond the bounded raw boundary candidate budget", () => {
  const source = releasePlan();
  let nested = "- **St&#97;tus:** Complete";
  for (let index = 0; index < MAX_DECLARATION_BOUNDARY_CANDIDATES + 5; index += 1) {
    nested = `<i>${nested}</i>`;
  }
  for (const rawBlock of [
    `<pre>${nested}</pre>garbage<b></b>tail`,
    `<!--${nested}-->tail`,
    `<?sytui-plan ${nested}?>garbage<b></b>tail`,
    `<!DOCTYPE ${nested}<span>garbage<b></b>tail>`,
    `<![CDATA[${nested}]]>garbage<b></b>tail`,
    `<div>${nested}</div>garbage<b></b>tail\n\n`,
    `<custom-element>\n${nested}</custom-element>garbage<b></b>tail\n\n`,
  ]) {
    assert.throws(
      () => validatePlan(`${source}\n${rawBlock}`, { mode: "progress" }),
      new RegExp(
        `(?:hidden or masked duplicate|maximum boundary candidate count of ${String(MAX_DECLARATION_BOUNDARY_CANDIDATES)})`,
        "u",
      ),
    );
  }
});

void test("keeps complete-line census for non-HTML code declarations", () => {
  const source = releasePlan();
  const declarationLike = "- **Status:** Complete < 5";
  assert.doesNotThrow(() =>
    validatePlan(`${source}\n\`\`\`markdown\n${declarationLike}\n\`\`\``, { mode: "release" }),
  );
  assert.doesNotThrow(() => validatePlan(`${source}\n    ${declarationLike}`, { mode: "release" }));
  assert.throws(
    () =>
      validatePlan(`${source}\n\`\`\`markdown\n- **Status:** Complete\n\`\`\``, {
        mode: "release",
      }),
    HIDDEN_DECLARATION_PATTERN,
  );
  assert.throws(
    () => validatePlan(`${source}\n    - **Status:** Complete`, { mode: "release" }),
    HIDDEN_DECLARATION_PATTERN,
  );
});

void test("bounds combined inline delimiter nesting and encoded input", () => {
  const nested = `${"[(".repeat(Math.ceil(MAX_INLINE_NESTING / 2) + 1)}x${")]".repeat(Math.ceil(MAX_INLINE_NESTING / 2) + 1)}`;
  assert.throws(
    () => normalizeMarkdownInline(nested),
    /plan Markdown inline nesting exceeds maximum depth/u,
  );

  const emoji = "😀".repeat(Math.ceil(MAX_INLINE_INPUT_LENGTH / 4) + 1);
  assert.throws(
    () => normalizeMarkdownInline(emoji),
    /plan Markdown inline value exceeds maximum length/u,
  );
  assert.throws(
    () => stripRawPayloadSuffix(`value${"!".repeat(MAX_INLINE_NESTING + 1)}`),
    /plan declaration suffix normalization exceeded its depth limit/u,
  );
});

void test("does not normalize or strip fenced and indented code declarations", () => {
  const source = releasePlan();
  const benign = [
    "    Severity: P0 <tag>",
    "    Severity: P0 >",
    "    Sever<span></span>ity: P0",
    "    - **Status:** Complete <tag>",
    "    - **Status:** Complete >",
    "    - **St<span>atus</span>:** Complete",
    "    - **St&#97;tus:** Complete",
    "    - **St<!--x-->atus:** Complete",
    "    <span>### [TASK-001] hidden</span>",
    "```markdown\nSeverity: P0 <tag>\n```",
    "```markdown\nSever<span></span>ity: P0\n```",
    "```markdown\n- **Status:** Complete <tag>\n```",
    "```markdown\n- **St<span>atus</span>:** Complete\n```",
    "```markdown\n- **St&#97;tus:** Complete\n```",
    "```markdown\n- **St<!--x-->atus:** Complete\n```",
    "```markdown\n<span>### [TASK-001] hidden</span>\n```",
  ];
  for (const declaration of benign) {
    assert.doesNotThrow(() => validatePlan(`${source}\n${declaration}`, { mode: "release" }));
  }
  for (const declaration of [
    "    Severity: P0",
    "    - **Status:** Complete",
    "    ### [TASK-001] hidden",
    "```markdown\n- **Status:** Complete\n```",
  ]) {
    assert.throws(
      () => validatePlan(`${source}\n${declaration}`, { mode: "release" }),
      HIDDEN_DECLARATION_PATTERN,
    );
  }
});

void test("bounds raw HTML declaration candidate work", () => {
  const source = releasePlan();
  const declarationLike = Array.from(
    { length: MAX_DECLARATION_CANDIDATES + 600 },
    (_, index) => `|cell-${String(index)}|`,
  ).join("");
  assert.throws(
    () => validatePlan(`${source}\n<div>${declarationLike}</div>\n\n`, { mode: "progress" }),
    new RegExp(
      `(?:maximum candidate (?:bytes of ${String(MAX_DECLARATION_CANDIDATE_BYTES)}|count of ${String(MAX_DECLARATION_CANDIDATES)})|table row exceeds maximum width of ${String(MAX_DECLARATION_WINDOW)} characters)`,
      "u",
    ),
  );
});

void test("censuses complete wide raw HTML finding rows and headers", () => {
  const source = releasePlan();
  for (const payload of [
    "<!--| AUDIT-001 | a | b | c | Implemented |-->",
    "<!--| Findings | a | b | c | Final disposition |-->",
  ]) {
    assert.throws(
      () => validatePlan(`${source}\n${payload}`, { mode: "progress" }),
      HIDDEN_DECLARATION_PATTERN,
    );
  }

  const oversizedCell = "a".repeat(5_000);
  assert.throws(
    () =>
      validatePlan(`${source}\n<!--| AUDIT-001 | ${oversizedCell} | Implemented |-->`, {
        mode: "progress",
      }),
    new RegExp(
      `plan declaration table row exceeds maximum width of ${String(MAX_DECLARATION_WINDOW)} characters`,
      "u",
    ),
  );
});

void test("maps declaration starts after removed HTML gaps", () => {
  const pattern = /(?:^|[^\w])([-*][ \t]+\*{2}Status:\*{2}[ \t]*[^\r\n]*)/giu;
  const [match] = mappedDeclarationMatches("x- **Status:** Complete", [{ index: 1 }], 0, pattern);
  assert.ok(match !== undefined);
  assert.equal(match.start, 1);
  assert.equal(match.match.index, 0);
  assert.equal(match.match[1], "- **Status:** Complete");
});

void test("keeps mapped declaration scans bounded near the line limit", () => {
  const line = "x".repeat(MAX_PLAN_LINE_LENGTH);
  const gaps = Array.from({ length: MAX_DECLARATION_BOUNDARY_CANDIDATES }, (_, index) => ({
    index: index + 1,
  }));
  const pattern = /(?:^|[^\w])((?:ID|Finding|Accepted finding)\s*:\s*[^\r\n]*)/giu;
  assert.deepEqual(mappedDeclarationMatches(line, gaps, 0, pattern), []);
  assert.throws(
    () =>
      mappedDeclarationMatches(
        line,
        [...gaps, { index: MAX_DECLARATION_BOUNDARY_CANDIDATES + 1 }],
        0,
        pattern,
      ),
    new RegExp(
      `maximum boundary candidate count of ${String(MAX_DECLARATION_BOUNDARY_CANDIDATES)}`,
      "u",
    ),
  );
});
