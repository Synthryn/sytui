import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkExamples, extractExamples } from "./docs-examples.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

void test("only ts and tsx fences are samples, each with the line its code starts on", () => {
  const examples = extractExamples(
    ["# Title", "```sh", "npm i", "```", "", "```tsx", "const a = 1;", "```"].join("\n"),
  );
  assert.deepEqual(examples, [
    { language: "tsx", line: 7, skipped: false, source: "const a = 1;\n" },
  ]);
});

void test("the skip marker applies across a blank line and only to the next fence", () => {
  const examples = extractExamples(
    [
      "<!-- docs-example: skip -->",
      "",
      "```ts",
      "run(<App />);",
      "```",
      "```ts",
      "const b = 2;",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(
    examples.map((example) => example.skipped),
    [true, false],
  );
});

void test("an unterminated sample is an error, not a silently dropped block", () => {
  assert.throws(() => extractExamples("```ts\nconst a = 1;\n"), /unterminated ts block at line 1/u);
});

void test("a sample naming an export that does not exist fails at its Markdown line", (t) => {
  mkdirSync(join(ROOT, ".cache"), { recursive: true });
  const directory = mkdtempSync(join(ROOT, ".cache", "docs-examples-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const document = join(directory, "sample.md");
  writeFileSync(
    document,
    [
      "# Sample",
      "",
      "```tsx",
      'import { Button, NoSuchExport } from "@synthryn/sytui";',
      "",
      "export const view = <Button>Save</Button>;",
      "export const missing = NoSuchExport;",
      "```",
      "",
    ].join("\n"),
  );
  const relativeDocument = document.slice(ROOT.length);
  const { checked, failures } = checkExamples([relativeDocument]);
  assert.equal(checked, 1);
  assert.equal(failures.length, 1, failures.join("\n"));
  assert.match(failures[0], /sample\.md:4: TS2305 .*NoSuchExport/u);
});
