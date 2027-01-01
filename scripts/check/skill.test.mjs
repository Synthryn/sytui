import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SKILL_PAGES } from "./docs-examples.mjs";
import { habitProblems, nameProblems, readLibrary } from "./skill.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const COMPONENTS = "skills/sytui/references/components.md";
const library = readLibrary();

/** The problems of the real skill after `edit` changed the text of `page`. */
function problemsAfter(page, edit) {
  const pages = new Map(SKILL_PAGES.map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
  const before = pages.get(page);
  const after = edit(before);
  assert.notEqual(after, before, "the edit changed nothing");
  return nameProblems(pages.set(page, after), library);
}

void test("a component the skill leaves out or invents is reported", () => {
  assert.deepEqual(
    problemsAfter(COMPONENTS, (text) => text.replaceAll("`Meter`", "Meter")),
    [`${COMPONENTS}: Meter is missing`],
  );
  assert.deepEqual(
    problemsAfter(COMPONENTS, (text) => text.replaceAll("`Meter`", "`Meter`, `Gauge`")),
    [`${COMPONENTS}: Gauge does not exist`],
  );
});

void test("a component added to the package is reported until the skill names it", () => {
  const pages = new Map(SKILL_PAGES.map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
  const grown = { ...library, components: [...library.components, "Gauge"] };
  assert.deepEqual(nameProblems(pages, grown), [`${COMPONENTS}: Gauge is missing`]);
});

void test("a wrong variant name is reported both ways", () => {
  assert.deepEqual(
    new Set(problemsAfter(COMPONENTS, (text) => text.replace("`quiet`", "`ghost`"))),
    new Set([
      `${COMPONENTS}: Button variant="ghost" does not exist`,
      `${COMPONENTS}: Button variant="quiet" is missing`,
      `${COMPONENTS}: SidebarTrigger variant="ghost" does not exist`,
      `${COMPONENTS}: SidebarTrigger variant="quiet" is missing`,
    ]),
  );
});

void test("an unknown entry point, command, guide or hook is reported", () => {
  const skill = "skills/sytui/SKILL.md";
  const invented =
    "\n`@synthryn/sytui/forms`, `npx sytui deploy`, `docs/guides/none.md`, `useNothing()`\n";
  assert.deepEqual(
    problemsAfter(skill, (text) => text + invented),
    [
      `${skill}: useNothing does not exist`,
      `${skill}: the entry point @synthryn/sytui/forms does not exist`,
      `${skill}: the command sytui deploy does not exist`,
      `${skill}: docs/guides/none.md does not exist`,
    ],
  );
});

const page = (code) => ["# Title", "", "```tsx", ...code, "```", ""].join("\n");

void test("a sample that does what the skill advises against is reported at its line", async () => {
  const cache = join(ROOT, ".cache");
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(join(cache, "skill-test-"));
  try {
    const head = 'import { Button } from "@synthryn/sytui";';
    writeFileSync(join(root, "good.md"), page([head, "export const a = <Button>Go</Button>;"]));
    writeFileSync(
      join(root, "bad.md"),
      page([
        head,
        'export const a = <Button className={() => "px-2"}>Go</Button>;',
        'export const b = <span className="text-red-500">No</span>;',
      ]),
    );
    writeFileSync(
      join(root, "unreported.md"),
      page([head, "export const wrong = <Button>Go</Button>;"]),
    );
    const problems = await habitProblems(["good.md", "bad.md", "unreported.md"], root);
    assert.equal(problems.length, 3, problems.join("\n"));
    assert.match(problems[0], /^bad\.md:5: .*focus/u);
    assert.equal(problems[1], "bad.md:6: a fixed colour; use a theme token");
    assert.equal(problems[2], "unreported.md:4: nothing reports this wrong sample");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
